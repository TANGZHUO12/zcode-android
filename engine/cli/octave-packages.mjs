// 外置 Octave 6.2.0（科学计算模块）的包清单：Debian 11（bullseye）arm64 官方归档 main 里的 89 个 .deb，装的时候在设备上
// 逐包下载、校验、只取要的文件（和 curl / R 同一个装法，archive: "deb-pick"）。不自己托管，不用任何私有桶。
//
// 由 tools/build-octave-packages.py 生成（2026-12-17），不要手改：要改规矩改生成器，再重新生成。
//   生成：python3 -I tools/build-octave-packages.py
//   核对：python3 -I tools/build-octave-packages.py --check
//
// 用法：state.mjs 的 octave 条目写 archive: "deb-pick"、packages: OCTAVE_PACKAGES；bytes / installedBytes / sha256 用下面导出的常量。
// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。
// pick 和 engine/cli/tar.mjs 的 extractDebPick 一个口径：
//   { exact: "包内路径", dest: "工具目录里的相对路径", mode }   取一个真文件。库都取包里的真文件、用 dest 改名成 NEEDED 里的名字
//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。
//   { subtree: "包内前缀", dest, exclude?: [glob…] }          取一整棵子树；glob 按子树里的相对路径比。
// 来源：每个包四个，按这个顺序写（同一个包在每处都是同一份字节；哪个来源下回来的都照样按 bytes / sha256 核对）：
//   https://mirrors.huaweicloud.com/debian/
//   https://mirrors.tuna.tsinghua.edu.cn/debian/
//   https://mirror.nju.edu.cn/debian/
//   https://archive.debian.org/debian/
//   前三个是国内镜像（用户定的，实测 2–4 MB/s）；最后一个是归档站，当兜底：Debian 11 的 LTS 已经结束，三个镜像哪天把 bullseye
//   下架，没有兜底就装不上了。安装器对一组来源先测速排顺序、同一组只测一次；归档站最慢，只在前三个都失败时才会用到。
//
// 装好之后的布局（OCTAVE_HOME 和 OCTAVE_EXEC_HOME 都指工具目录本身）：
//   bin/octave-cli                                   入口
//   lib/<NEEDED 名>                                   91 个依赖库平铺（含 Octave 自己的 liboctave / liboctinterp）
//   lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/
//       8 个 .oct + PKG_ADD（裁过的，来自附件）   Octave 的模块：这个目录是 Octave 编在 liboctinterp 里的搜索路径（相对 OCTAVE_EXEC_HOME）；
//                                           原装的 PKG_ADD 不从包里取，见下面「附件」
//   share/octave/6.2.0/m/**                           Octave 的脚本
//   share/octave/6.2.0/etc/                           built-in-docstrings（help 要它）、CITATION、NEWS 等
//   LICENSES/                                        每个被取的包的 copyright 原文，加 GPL-3 全文（取自 base-files：Octave 是 GPL-3，
//                                                     它的 copyright 只写了「全文见 /usr/share/common-licenses/GPL-3」）
//   locale/C.UTF-8/                                  C.UTF-8 的 locale 数据，12 个文件（附件 octave-support/，见下面）
//   SOURCES.txt                                      附件的来源说明
//
// 数字怎么来的（都是生成器从 .deb 和附件里算出来的，不是估的）：
//   包数 89：从 bin/octave-cli 和 8 个 .oct 模块按 ELF 的 NEEDED 逐层算闭包，真正被取到文件的才在清单里；
//     App 自带的 glibc（engine/glibc/）里已有的库不取、由它提供（符号版本逐个核过，够用）。
//   OCTAVE_DOWNLOAD_BYTES = 41898946    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。
//   OCTAVE_INSTALLED_BYTES = 116549412    = 从包里取的 114673018 + 附件的 1876394：
//     前者是 pick 命中的普通文件在包里的字节数，后者是 engine/cli/octave-support/ 里全部文件的字节数（装的时候都落进工具目录）。
//   OCTAVE_INSTALLED_FILES = 1221    = 从包里取的 1207 个 + 附件的 14 个。
//   OCTAVE_PACKAGES_SHA256 = 4d549c5d9ffc8b225630d9e4a63666c5c82645c2f97dc52fdd22e8ab2feb395c
//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R 的条目同一个算法；
//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。
//
// BLAS / LAPACK：参考实现（libblas3 + liblapack3，Debian 的默认；纯 Fortran、单线程）。要换 OpenBLAS：--blas openblas 重新生成。
//
// Octave 的 12 个 .oct 模块取 8 个，都在上面那个目录里：
//   3 个的依赖本来就在 octave-cli 的 Depends 闭包里：__init_gnuplot__.oct、fftw.oct、gzip.oct。
//   另 5 个是数值计算常用的，靠下面三条模块闭包拿回来（它们是 Debian 的 Recommends，不在 Depends
//   闭包里；--without-extra 重新生成可以关掉）：
//   · glpk：libglpk40、libltdl7 -> __glpk__.oct -> glpk（线性规划、整数规划；qp 有一处分支也走它）。Octave 6.2 自己没有 linprog，那是 optim 包里的，这里装不了
//   · qhull：libqhull8.0 -> __delaunayn__.oct、__voronoi__.oct、convhulln.oct -> convhull、convhulln、delaunay、delaunayn、voronoi、voronoin、tsearchn、dsearchn、griddata、griddata3、griddatan（凸包、Delaunay 三角化、Voronoi 图、散点插值）
//   · sundials：libsundials-ida4、libsundials-sunlinsol2、libsundials-sunmatrix2、libklu1、libbtf1 -> __ode15__.oct -> ode15s、ode15i、decic（刚性常微分方程）
//   还是不带的 4 个（故意不要它们的包，取了也加载不了）：
//   · __init_fltk__.oct：FLTK 界面工具包（libfltk1.3、libfltk-gl1.3）：手机上不画图、没有窗口系统
//   · __fltk_uigetfile__.oct：FLTK 界面工具包（同上）：图形界面的文件对话框
//   · audiodevinfo.oct：音频设备（libportaudio2，还要 alsa / jack）：audiodevinfo、audioplayer、audiorecorder 在手机上用不上
//   · audioread.oct：读写音频文件（libsndfile1，还要 flac / ogg / vorbis / opus）：audioread / audiowrite / audioinfo 用不上
//
// 附件 engine/cli/octave-support/（也是这个生成器产出的；清单条目写 support: "octave-support"，安装器的 copySupport 把它原样叠进
//   工具目录，14 个文件、1876394 字节，都算在上面的装好字节数里）：
//   lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/PKG_ADD
//     Octave 每次启动都执行模块目录里的这个文件。原装的那份（octave 包里
//     usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/PKG_ADD，sha256 3a1ff524c55f5004a5455905f9a28906579b1bbfc01e6be23133d7749b42ec98，
//     2545 字节、44 行）不从包里取——copySupport 遇到官方包里已有同名文件会报错——换成这份裁过的
//     （sha256 4363509505ce27dd55f49b9c24b76414e5e7084c045f4b6aaf6954243bcd144b，264 字节）：逐行照抄，只去掉 41 行。
//     去掉 40 行 autoload（第 4–43 行）：audiodevinfo.oct 37 行；audioread.oct 3 行——目标是我们没带的 .oct，留着的话每次启动每行报一条「autoload: '…' is not an absolute filename」。
//     去掉 1 行（原文件第 3 行）：if (__have_gnuplot__ ()) register_graphics_toolkit ("gnuplot"); endif
//       它每次启动都去跑 gnuplot --version，手机上打出一行 /system/xbin/gnuplot: Permission denied；手机上没有 gnuplot
//       （Octave 只算不画图），不在启动时探它。
//     保留 3 行，一字没改（原文件第 1 行、第 2 行、第 44 行）；
//     autoload ("__have_gnuplot__", "__init_gnuplot__.oct"); 留着：autoload 只登记、不马上加载，这个 .oct 是带了的。
//     生成器核过：裁过的文件里每个 .oct 的名字都在取了的模块里。
//   locale/C.UTF-8/（12 个文件）
//     和 engine/cli/jdk-support/locale/C.UTF-8/ 是同一批（逐字节拷，每个文件的 sha256 见 octave-support/SOURCES.txt）。
//     为什么要带：App 的 glibc 2.31 没有内置 UTF-8 locale。只给 LC_ALL=C.UTF-8、glibc 找不到这个 locale 时，Octave 的字符集
//     退成 ASCII——脚本写出的中文文件名在磁盘上变成一串 ?（中文结果.txt → ???????????.txt），输出里的中文也成了 ?。
//     启动器看到工具目录下有真实的 locale/ 目录就把 LOCPATH 指过去，字符集才是 UTF-8。
//   SOURCES.txt：上面两样的来源、改了什么、每个文件的 sha256。
//
// 没验的：电脑上只能做静态核对（ELF、闭包、符号版本）；Octave 在手机上起不起得来、算得对不对，要真机验。

export const OCTAVE_PACKAGES_SHA256 = "4d549c5d9ffc8b225630d9e4a63666c5c82645c2f97dc52fdd22e8ab2feb395c";
export const OCTAVE_DOWNLOAD_BYTES = 41898946;
export const OCTAVE_INSTALLED_BYTES = 116549412;
export const OCTAVE_INSTALLED_FILES = 1221;

export const OCTAVE_PACKAGES = [
  {
    file: "pool/main/o/octave/octave_6.2.0-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/o/octave/octave_6.2.0-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/o/octave/octave_6.2.0-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/o/octave/octave_6.2.0-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/o/octave/octave_6.2.0-1_arm64.deb",
    ],
    bytes: 2165384,
    sha256: "816f0263f9f77ffc269911b91aa0105c49b60b71823fa1e2d168760c64218e5e",
    pick: [
      { exact: "usr/bin/octave-cli", dest: "bin/octave-cli", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__delaunayn__.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__delaunayn__.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__glpk__.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__glpk__.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__init_gnuplot__.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__init_gnuplot__.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__ode15__.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__ode15__.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__voronoi__.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/__voronoi__.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/convhulln.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/convhulln.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/fftw.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/fftw.oct", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/gzip.oct", dest: "lib/aarch64-linux-gnu/octave/6.2.0/oct/aarch64-unknown-linux-gnu/gzip.oct", mode: 0o755 },
      { exact: "usr/share/doc/octave/copyright", dest: "LICENSES/octave_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/o/octave/octave-common_6.2.0-1_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/o/octave/octave-common_6.2.0-1_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/o/octave/octave-common_6.2.0-1_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/o/octave/octave-common_6.2.0-1_all.deb",
      "https://archive.debian.org/debian/pool/main/o/octave/octave-common_6.2.0-1_all.deb",
    ],
    bytes: 5701764,
    sha256: "4fc1b7b825ca3522f629e759c2f185ba20329b7eea1843f057cc6e74e2af9a1e",
    pick: [
      { subtree: "usr/share/octave/6.2.0/m", dest: "share/octave/6.2.0/m" },
      { subtree: "usr/share/octave/6.2.0/etc", dest: "share/octave/6.2.0/etc", exclude: ["doc-cache", "default-qt-settings", "tests/**"] },
      { exact: "usr/share/doc/octave-common/copyright", dest: "LICENSES/octave-common_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/o/octave/liboctave8_6.2.0-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/o/octave/liboctave8_6.2.0-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/o/octave/liboctave8_6.2.0-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/o/octave/liboctave8_6.2.0-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/o/octave/liboctave8_6.2.0-1_arm64.deb",
    ],
    bytes: 6812888,
    sha256: "19f69f563c252c558eb8d82bfa91967015965df2de791b9d98bbb5701a301aad",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liboctave.so.8.0.1", dest: "lib/liboctave.so.8", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/liboctinterp.so.8.0.1", dest: "lib/liboctinterp.so.8", mode: 0o755 },
      { exact: "usr/share/doc/liboctave8/copyright", dest: "LICENSES/liboctave8_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
      "https://archive.debian.org/debian/pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
    ],
    bytes: 70240,
    sha256: "439b80966a0de3946c69981723318c5729d34724e9bf64793b8b8f8237b8fca3",
    pick: [
      { exact: "usr/share/common-licenses/GPL-3", dest: "LICENSES/GPL-3", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
    ],
    bytes: 201340,
    sha256: "7d782bece7b4a36bed045a7e17d17244cb8f7e4732466091b01412ebf215defb",
    pick: [
      { exact: "usr/share/doc/gcc-10-base/copyright", dest: "LICENSES/gcc-10-base_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/liba/libaec/libaec0_1.0.4-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/liba/libaec/libaec0_1.0.4-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/liba/libaec/libaec0_1.0.4-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/liba/libaec/libaec0_1.0.4-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/liba/libaec/libaec0_1.0.4-1_arm64.deb",
    ],
    bytes: 19820,
    sha256: "d71f8f3448d2aa6df31707bb97db9b307305011f9e3ae19a270f2a8858657a45",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libaec.so.0.0.10", dest: "lib/libaec.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libaec0/copyright", dest: "LICENSES/libaec0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libamd2_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libamd2_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libamd2_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 33072,
    sha256: "fe2352dce19103cd37fcb52979f599e0aad07f581a479e94abfe37c7da3d52eb",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libamd.so.2.4.6", dest: "lib/libamd.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libamd2/copyright", dest: "LICENSES/libamd2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/a/arpack/libarpack2_3.8.0-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/a/arpack/libarpack2_3.8.0-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/a/arpack/libarpack2_3.8.0-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/a/arpack/libarpack2_3.8.0-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/a/arpack/libarpack2_3.8.0-1_arm64.deb",
    ],
    bytes: 84156,
    sha256: "d9baf93cd93b528c331f9fd23ed0ad8fa901cd15ff6b07c914ceffa051eb02fe",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libarpack.so.2.1.0", dest: "lib/libarpack.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libarpack2/copyright", dest: "LICENSES/libarpack2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
    ],
    bytes: 100480,
    sha256: "110e3097a39569b752938bf0900f872be46673ccce75ae9af7a348c495fa5cfa",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/blas/libblas.so.3.9.0", dest: "lib/libblas.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libblas3/copyright", dest: "LICENSES/libblas3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
    ],
    bytes: 266964,
    sha256: "52ca7f90de6cb6576a0a5cf5712fc4ae7344b79c44b8a1548087fd5d92bf1f64",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlicommon.so.1.0.9", dest: "lib/libbrotlicommon.so.1", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlidec.so.1.0.9", dest: "lib/libbrotlidec.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libbrotli1/copyright", dest: "LICENSES/libbrotli1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb",
    ],
    bytes: 106012,
    sha256: "614d36d41b670955a75526865bd321703f2accb6e0c07ee4c283fbba12e494df",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbsd.so.0.11.3", dest: "lib/libbsd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libbsd0/copyright", dest: "LICENSES/libbsd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libbtf1_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libbtf1_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libbtf1_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libbtf1_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libbtf1_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 24352,
    sha256: "ceadce3d5aa815e5d38bcd2a24cfdb98a6d9d9a537e1226e90828721f4681338",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbtf.so.1.2.6", dest: "lib/libbtf.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libbtf1/copyright", dest: "LICENSES/libbtf1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libcamd2_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libcamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libcamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libcamd2_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libcamd2_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 33916,
    sha256: "6026d8423de03396f393f1e469eebc29d5ff2a26628aa2d06ff6b3cb6f3e0529",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcamd.so.2.4.6", dest: "lib/libcamd.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcamd2/copyright", dest: "LICENSES/libcamd2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libccolamd2_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libccolamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libccolamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libccolamd2_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libccolamd2_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 36624,
    sha256: "211cc1651346d9878cb1c91d2859fe4cb8a6cba5ed580aa09481f2b066e28091",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libccolamd.so.2.9.6", dest: "lib/libccolamd.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libccolamd2/copyright", dest: "LICENSES/libccolamd2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libcholmod3_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libcholmod3_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libcholmod3_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libcholmod3_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libcholmod3_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 290024,
    sha256: "67a626e90e5a753dd74710937888f82b0b7426201b7d400c2dfa64660969abbd",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcholmod.so.3.0.14", dest: "lib/libcholmod.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libcholmod3/copyright", dest: "LICENSES/libcholmod3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libcolamd2_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libcolamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libcolamd2_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libcolamd2_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libcolamd2_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 31028,
    sha256: "680f19d9797820d94ef5a7a4536eb3d3bcfbeb6ec483d3ee4d9ebbba9b321ffa",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcolamd.so.2.9.6", dest: "lib/libcolamd.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcolamd2/copyright", dest: "LICENSES/libcolamd2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/e/e2fsprogs/libcom-err2_1.46.2-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.46.2-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.46.2-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.46.2-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/e/e2fsprogs/libcom-err2_1.46.2-2_arm64.deb",
    ],
    bytes: 74040,
    sha256: "fc95d415c35f5b687871f660a5bf66963fd117daa490110499119411e2d6145e",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libcom_err.so.2.1", dest: "lib/libcom_err.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcom-err2/copyright", dest: "LICENSES/libcom-err2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/c/curl/libcurl3-gnutls_7.74.0-1.3+deb11u13_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/c/curl/libcurl3-gnutls_7.74.0-1.3+deb11u13_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/c/curl/libcurl3-gnutls_7.74.0-1.3+deb11u13_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/c/curl/libcurl3-gnutls_7.74.0-1.3+deb11u13_arm64.deb",
      "https://archive.debian.org/debian/pool/main/c/curl/libcurl3-gnutls_7.74.0-1.3+deb11u13_arm64.deb",
    ],
    bytes: 323720,
    sha256: "de17d0e38ec1bbf909ad621757d53b3c5936bae3ed05b16e5b9b28a1f645a1ec",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcurl-gnutls.so.4.7.0", dest: "lib/libcurl-gnutls.so.4", mode: 0o755 },
      { exact: "usr/share/doc/libcurl3-gnutls/copyright", dest: "LICENSES/libcurl3-gnutls_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libcxsparse3_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libcxsparse3_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libcxsparse3_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libcxsparse3_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libcxsparse3_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 72436,
    sha256: "c71e289d2964aa3a9c2e20c15c758faaace57dfa62db86ba03ab12d6ea225539",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcxsparse.so.3.2.0", dest: "lib/libcxsparse.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libcxsparse3/copyright", dest: "LICENSES/libcxsparse3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
    ],
    bytes: 47684,
    sha256: "a1adc22600ea5e44e8ea715972ac2af7994cc7ff4d94bba8e8b01abb9ddbdfd0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdeflate.so.0", dest: "lib/libdeflate.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libdeflate0/copyright", dest: "LICENSES/libdeflate0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
    ],
    bytes: 20648,
    sha256: "eb748e33ae4ed46f5a4c14b7a2a09792569f2029ede319d0979c373829ba1532",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libffi.so.7.1.0", dest: "lib/libffi.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libffi7/copyright", dest: "LICENSES/libffi7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fftw3/libfftw3-double3_3.3.8-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fftw3/libfftw3-double3_3.3.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fftw3/libfftw3-double3_3.3.8-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fftw3/libfftw3-double3_3.3.8-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/f/fftw3/libfftw3-double3_3.3.8-2_arm64.deb",
    ],
    bytes: 384696,
    sha256: "daed20aa622c8d76b4c32365fcda0921267bdc281bad16d14d30b96cd8cadb20",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfftw3.so.3.5.8", dest: "lib/libfftw3.so.3", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libfftw3_threads.so.3.5.8", dest: "lib/libfftw3_threads.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libfftw3-double3/copyright", dest: "LICENSES/libfftw3-double3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fftw3/libfftw3-single3_3.3.8-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fftw3/libfftw3-single3_3.3.8-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fftw3/libfftw3-single3_3.3.8-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fftw3/libfftw3-single3_3.3.8-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/f/fftw3/libfftw3-single3_3.3.8-2_arm64.deb",
    ],
    bytes: 629704,
    sha256: "6d81977d9f02ee49b65515b9bc5cf46ed5ea98437d0be2b9ca05e699d2adeb9a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfftw3f.so.3.5.8", dest: "lib/libfftw3f.so.3", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libfftw3f_threads.so.3.5.8", dest: "lib/libfftw3f_threads.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libfftw3-single3/copyright", dest: "LICENSES/libfftw3-single3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
    ],
    bytes: 343668,
    sha256: "18b13ef8a46e9d79ba6a6ba2db0c86e42583277b5d47f6942f3223e349c22641",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfontconfig.so.1.12.0", dest: "lib/libfontconfig.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libfontconfig1/copyright", dest: "LICENSES/libfontconfig1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u1_arm64.deb",
    ],
    bytes: 392932,
    sha256: "b25f1c148498dd2b49dc30da0a2b2537a7bd0cb34afb8ea681dd145053c9a3f8",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfreetype.so.6.17.4", dest: "lib/libfreetype.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libfreetype6/copyright", dest: "LICENSES/libfreetype6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
    ],
    bytes: 493972,
    sha256: "61ec779149f20923b30adad7bdf4732957e88a5b6a26d94b2210dfe79409959b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgcrypt.so.20.2.8", dest: "lib/libgcrypt.so.20", mode: 0o755 },
      { exact: "usr/share/doc/libgcrypt20/copyright", dest: "LICENSES/libgcrypt20_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
    ],
    bytes: 333028,
    sha256: "967866fc2caf00fd28a3a515234131d7301043288b4a36e46b7dc16050a6f862",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgfortran.so.5.0.0", dest: "lib/libgfortran.so.5", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/libg/libglvnd/libgl1_1.3.2-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libglvnd/libgl1_1.3.2-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libglvnd/libgl1_1.3.2-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libg/libglvnd/libgl1_1.3.2-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libg/libglvnd/libgl1_1.3.2-1_arm64.deb",
    ],
    bytes: 91448,
    sha256: "18075b79c22b06bb25b9b4f3fa44a42127c40e573b34703af3f4c0b780cae29a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libGL.so.1.7.0", dest: "lib/libGL.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libgl1/copyright", dest: "LICENSES/libgl1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gl2ps/libgl2ps1.4_1.4.2+dfsg1-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gl2ps/libgl2ps1.4_1.4.2+dfsg1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gl2ps/libgl2ps1.4_1.4.2+dfsg1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gl2ps/libgl2ps1.4_1.4.2+dfsg1-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/gl2ps/libgl2ps1.4_1.4.2+dfsg1-1_arm64.deb",
    ],
    bytes: 36928,
    sha256: "989c066bd91aa9ac18d9d571fba404038e25893da99c0fd86fbecda15be89372",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgl2ps.so.1.4.2", dest: "lib/libgl2ps.so.1.4", mode: 0o755 },
      { exact: "usr/share/doc/libgl2ps1.4/copyright", dest: "LICENSES/libgl2ps1.4_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/glpk/libglpk40_5.0-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/glpk/libglpk40_5.0-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/glpk/libglpk40_5.0-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/glpk/libglpk40_5.0-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/glpk/libglpk40_5.0-1_arm64.deb",
    ],
    bytes: 343732,
    sha256: "6889dafc1a915f0b50436656217153182c8878c94839a78becd5d1a8c4f545bf",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libglpk.so.40.3.1", dest: "lib/libglpk.so.40", mode: 0o755 },
      { exact: "usr/share/doc/libglpk40/copyright", dest: "LICENSES/libglpk40_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libglu/libglu1-mesa_9.0.1-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libglu/libglu1-mesa_9.0.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libglu/libglu1-mesa_9.0.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libg/libglu/libglu1-mesa_9.0.1-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libg/libglu/libglu1-mesa_9.0.1-1_arm64.deb",
    ],
    bytes: 145564,
    sha256: "6c6d53410934ce0ee807a66e412b0b22c2352835e7e661c0f41cc7885d59aeec",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libGLU.so.1.3.1", dest: "lib/libGLU.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libglu1-mesa/copyright", dest: "LICENSES/libglu1-mesa_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libglvnd/libglvnd0_1.3.2-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libglvnd/libglvnd0_1.3.2-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libglvnd/libglvnd0_1.3.2-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libg/libglvnd/libglvnd0_1.3.2-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libg/libglvnd/libglvnd0_1.3.2-1_arm64.deb",
    ],
    bytes: 44300,
    sha256: "5d7a05a966d1df43ca440245dfc7e18a51fc974f665441fc87180a605a0481d9",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libGLdispatch.so.0.0.0", dest: "lib/libGLdispatch.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libglvnd0/copyright", dest: "LICENSES/libglvnd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libglvnd/libglx0_1.3.2-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libglvnd/libglx0_1.3.2-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libglvnd/libglx0_1.3.2-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libg/libglvnd/libglx0_1.3.2-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libg/libglvnd/libglx0_1.3.2-1_arm64.deb",
    ],
    bytes: 32032,
    sha256: "a53aec87ff8d3ae181c320c01bc190f752a276d5e5ca87e624f9058a4b520bf2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libGLX.so.0.0.0", dest: "lib/libGLX.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libglx0/copyright", dest: "LICENSES/libglx0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
    ],
    bytes: 541192,
    sha256: "d52619b6ff8829aa5424dfe3189dd05f22118211e69273e9576030584ffcce80",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgmp.so.10.4.1", dest: "lib/libgmp.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libgmp10/copyright", dest: "LICENSES/libgmp10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u5_arm64.deb",
    ],
    bytes: 1262288,
    sha256: "1f08bdc5db597cf1f5d7f79f66a714b5b1be454e68b4208f04cfb06058610124",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgnutls.so.30.29.1", dest: "lib/libgnutls.so.30", mode: 0o755 },
      { exact: "usr/share/doc/libgnutls30/copyright", dest: "LICENSES/libgnutls30_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
    ],
    bytes: 91556,
    sha256: "813af2e0b8ba0a7cea18c988cd843412ef6d0415700fc860d62816750e741670",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgomp.so.1.0.0", dest: "lib/libgomp.so.1", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
    ],
    bytes: 74576,
    sha256: "d1116f4281d6db35279799a21051e0d0e2600d110d7ee2b95b3cca6bec28067c",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libgpg-error.so.0.29.0", dest: "lib/libgpg-error.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libgpg-error0/copyright", dest: "LICENSES/libgpg-error0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/graphicsmagick/libgraphicsmagick++-q16-12_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/graphicsmagick/libgraphicsmagick++-q16-12_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/graphicsmagick/libgraphicsmagick++-q16-12_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/graphicsmagick/libgraphicsmagick++-q16-12_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/graphicsmagick/libgraphicsmagick++-q16-12_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
    ],
    bytes: 126376,
    sha256: "46c1cf046e4ac13e5bc910c4ccc6475295a5f1ce6f7e77d4e2ec565e3ade6920",
    pick: [
      { exact: "usr/lib/libGraphicsMagick++-Q16.so.12.5.0", dest: "lib/libGraphicsMagick++-Q16.so.12", mode: 0o755 },
      { exact: "usr/share/doc/libgraphicsmagick++-q16-12/copyright", dest: "LICENSES/libgraphicsmagick++-q16-12_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/graphicsmagick/libgraphicsmagick-q16-3_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/graphicsmagick/libgraphicsmagick-q16-3_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/graphicsmagick/libgraphicsmagick-q16-3_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/graphicsmagick/libgraphicsmagick-q16-3_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/graphicsmagick/libgraphicsmagick-q16-3_1.4+really1.3.36+hg16481-2+deb11u1_arm64.deb",
    ],
    bytes: 1029948,
    sha256: "c838dba021ec59da46b4fea58c8eb5d3c342909f9e5fd72af6248100a82b7285",
    pick: [
      { exact: "usr/lib/libGraphicsMagick-Q16.so.3.22.0", dest: "lib/libGraphicsMagick-Q16.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libgraphicsmagick-q16-3/copyright", dest: "LICENSES/libgraphicsmagick-q16-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u5_arm64.deb",
    ],
    bytes: 155932,
    sha256: "6bc41826de805baa51b05de4970d4c597c0509d1013db20fd46bb42ea65a9002",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgssapi_krb5.so.2.2", dest: "lib/libgssapi_krb5.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libgssapi-krb5-2/copyright", dest: "LICENSES/libgssapi-krb5-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/h/hdf5/libhdf5-103-1_1.10.6+repack-4+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/h/hdf5/libhdf5-103-1_1.10.6+repack-4+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/h/hdf5/libhdf5-103-1_1.10.6+repack-4+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/h/hdf5/libhdf5-103-1_1.10.6+repack-4+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/h/hdf5/libhdf5-103-1_1.10.6+repack-4+deb11u1_arm64.deb",
    ],
    bytes: 1031500,
    sha256: "5f051dfa0c2f6d369e9322fa0c175717c61dce21d3bfa316e0271c949b3b834d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libhdf5_serial.so.103.2.0", dest: "lib/libhdf5_serial.so.103", mode: 0o755 },
      { exact: "usr/share/doc/libhdf5-103-1/copyright", dest: "LICENSES/libhdf5-103-1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
    ],
    bytes: 316160,
    sha256: "3e9eea5e474dd98a7de9e4c1ecfbfd6f6efb1d40bf51d6473de9713cf41d2191",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libhogweed.so.6.4", dest: "lib/libhogweed.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libhogweed6/copyright", dest: "LICENSES/libhogweed6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/i/icu/libicu67_67.1-7_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/i/icu/libicu67_67.1-7_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/i/icu/libicu67_67.1-7_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/i/icu/libicu67_67.1-7_arm64.deb",
      "https://archive.debian.org/debian/pool/main/i/icu/libicu67_67.1-7_arm64.deb",
    ],
    bytes: 8467172,
    sha256: "776303db230b275d8a17dfe8f0012bf61093dfc910f0d51f175be36707686efe",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libicudata.so.67.1", dest: "lib/libicudata.so.67", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicuuc.so.67.1", dest: "lib/libicuuc.so.67", mode: 0o755 },
      { exact: "usr/share/doc/libicu67/copyright", dest: "LICENSES/libicu67_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
    ],
    bytes: 85288,
    sha256: "0d2e6d39bf65f16861f284be567c1a6c5d4dc6b54dcfdf9dba631546ff4e6796",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libidn2.so.0.3.7", dest: "lib/libidn2.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libidn2-0/copyright", dest: "LICENSES/libidn2-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
    ],
    bytes: 27756,
    sha256: "b71b3e62e162f64cb24466bf7c6e40b05ce2a67ca7fed26d267d498f2896d549",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjbig.so.0", dest: "lib/libjbig.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libjbig0/copyright", dest: "LICENSES/libjbig0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
    ],
    bytes: 133464,
    sha256: "8903394de23dc6ead5abfc80972c8fd44300c9903ad4589d0df926e71977d881",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjpeg.so.62.3.0", dest: "lib/libjpeg.so.62", mode: 0o755 },
      { exact: "usr/share/doc/libjpeg62-turbo/copyright", dest: "LICENSES/libjpeg62-turbo_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/krb5/libk5crypto3_1.18.3-6+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/k/krb5/libk5crypto3_1.18.3-6+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/krb5/libk5crypto3_1.18.3-6+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/k/krb5/libk5crypto3_1.18.3-6+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/k/krb5/libk5crypto3_1.18.3-6+deb11u5_arm64.deb",
    ],
    bytes: 114504,
    sha256: "965afcbbf717c55d625343c86548c156a26e54dc1905776421ff6a21515784cc",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libk5crypto.so.3.1", dest: "lib/libk5crypto.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libk5crypto3/copyright", dest: "LICENSES/libk5crypto3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
    ],
    bytes: 15364,
    sha256: "7101c2380ab47a3627a6fa076a149ab71078263064f936fccbd43efbaed4a2da",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libkeyutils.so.1.9", dest: "lib/libkeyutils.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libkeyutils1/copyright", dest: "LICENSES/libkeyutils1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libklu1_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libklu1_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libklu1_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libklu1_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libklu1_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 75428,
    sha256: "30bbba96ad7f1056cf4741b49b8b6703c0d185622bcd9dbee7eac9602db2dab3",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libklu.so.1.3.8", dest: "lib/libklu.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libklu1/copyright", dest: "LICENSES/libklu1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/krb5/libkrb5-3_1.18.3-6+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/k/krb5/libkrb5-3_1.18.3-6+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/krb5/libkrb5-3_1.18.3-6+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/k/krb5/libkrb5-3_1.18.3-6+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/k/krb5/libkrb5-3_1.18.3-6+deb11u5_arm64.deb",
    ],
    bytes: 346672,
    sha256: "1d70ec972e1d1f19c1b0d82f9941f1208ae8506ec38e4b29b816b64cf4c04351",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5.so.3.3", dest: "lib/libkrb5.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5-3/copyright", dest: "LICENSES/libkrb5-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/krb5/libkrb5support0_1.18.3-6+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/k/krb5/libkrb5support0_1.18.3-6+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/k/krb5/libkrb5support0_1.18.3-6+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/k/krb5/libkrb5support0_1.18.3-6+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/k/krb5/libkrb5support0_1.18.3-6+deb11u5_arm64.deb",
    ],
    bytes: 65148,
    sha256: "b0eac63312a9cda796c92d649b19346ccf2d6558fce75daac528bad7f132071c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5support.so.0.1", dest: "lib/libkrb5support.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5support0/copyright", dest: "LICENSES/libkrb5support0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
    ],
    bytes: 1538072,
    sha256: "71d9bfa4715d9a56575d1ea7a2530a4d0d9982ccdc7fc3a788eb88bb921f9918",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/lapack/liblapack.so.3.9.0", dest: "lib/liblapack.so.3", mode: 0o755 },
      { exact: "usr/share/doc/liblapack3/copyright", dest: "LICENSES/liblapack3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lcms2/liblcms2-2_2.12~rc1-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lcms2/liblcms2-2_2.12~rc1-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lcms2/liblcms2-2_2.12~rc1-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/l/lcms2/liblcms2-2_2.12~rc1-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/l/lcms2/liblcms2-2_2.12~rc1-2_arm64.deb",
    ],
    bytes: 140276,
    sha256: "6d92ee1f0d427b88ab9bff32c769b61e2597c8fb289589ca0731a7e77d490d6e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblcms2.so.2.0.12", dest: "lib/liblcms2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/liblcms2-2/copyright", dest: "LICENSES/liblcms2-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
    ],
    bytes: 221596,
    sha256: "4803bddc9ff915cd91d0cc4ec22c6ab5e07b213e6a44118025fdab8bfa6d20ba",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblber-2.4.so.2.11.5", dest: "lib/liblber-2.4.so.2", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libldap_r-2.4.so.2.11.5", dest: "lib/libldap_r-2.4.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libldap-2.4-2/copyright", dest: "LICENSES/libldap-2.4-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libt/libtool/libltdl7_2.4.6-15_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libt/libtool/libltdl7_2.4.6-15_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libt/libtool/libltdl7_2.4.6-15_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libt/libtool/libltdl7_2.4.6-15_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libt/libtool/libltdl7_2.4.6-15_arm64.deb",
    ],
    bytes: 389772,
    sha256: "e13bc091b1493c3bbb0e6554e73bd4d913358fdcd267152d1dcb32a5a3b94e27",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libltdl.so.7.3.1", dest: "lib/libltdl.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libltdl7/copyright", dest: "LICENSES/libltdl7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
    ],
    bytes: 27868,
    sha256: "3c490cdcce9d25e702e6587b6166cd8e7303fce8343642d9d5d99695282a9e5c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libmd.so.0.0.4", dest: "lib/libmd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libmd0/copyright", dest: "LICENSES/libmd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/m/metis/libmetis5_5.1.0.dfsg-7_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/m/metis/libmetis5_5.1.0.dfsg-7_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/m/metis/libmetis5_5.1.0.dfsg-7_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/m/metis/libmetis5_5.1.0.dfsg-7_arm64.deb",
      "https://archive.debian.org/debian/pool/main/m/metis/libmetis5_5.1.0.dfsg-7_arm64.deb",
    ],
    bytes: 154120,
    sha256: "bb3ac8251ea88e26962822d32a9175ea60e0c94d93395012b3237d1334fdcc68",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libmetis.so.5.1.0", dest: "lib/libmetis.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libmetis5/copyright", dest: "LICENSES/libmetis5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
    ],
    bytes: 277252,
    sha256: "5061c931f95dc7277d95fc58bce7c17b1a95c6aa9a9aac781784f3b3dc909047",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnettle.so.8.4", dest: "lib/libnettle.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libnettle8/copyright", dest: "LICENSES/libnettle8_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u1_arm64.deb",
    ],
    bytes: 74192,
    sha256: "a329ceff4ecc6071b63f9a5b753a9bfa4e92352cd311cb992f36ad39fb657d50",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnghttp2.so.14.20.1", dest: "lib/libnghttp2.so.14", mode: 0o755 },
      { exact: "usr/share/doc/libnghttp2-14/copyright", dest: "LICENSES/libnghttp2-14_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
    ],
    bytes: 327844,
    sha256: "ac6e8eda3277708069bc6f03aff06dc319855d64ede9fca219938e52f92ee09c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libp11-kit.so.0.3.0", dest: "lib/libp11-kit.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libp11-kit0/copyright", dest: "LICENSES/libp11-kit0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
      "https://archive.debian.org/debian/pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
    ],
    bytes: 318400,
    sha256: "21cac4064a41dbc354295c437f37bf623f9004513a97a6fa030248566aa986e9",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libpcre.so.3.13.3", dest: "lib/libpcre.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libpcre3/copyright", dest: "LICENSES/libpcre3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libp/libpng1.6/libpng16-16_1.6.37-3_arm64.deb",
    ],
    bytes: 288696,
    sha256: "f5f61274aa5f71b9e44b077bd7b9fa9cd5ff71d8b8295f47dc1b2d45378aa73e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpng16.so.16.37.0", dest: "lib/libpng16.so.16", mode: 0o755 },
      { exact: "usr/share/doc/libpng16-16/copyright", dest: "LICENSES/libpng16-16_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
    ],
    bytes: 57080,
    sha256: "12637647316e770c37a4bfec7aef27ed472f2850b5f59dd508505dda32519584",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpsl.so.5.3.2", dest: "lib/libpsl.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libpsl5/copyright", dest: "LICENSES/libpsl5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/q/qhull/libqhull8.0_2020.2-3_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/q/qhull/libqhull8.0_2020.2-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/q/qhull/libqhull8.0_2020.2-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/q/qhull/libqhull8.0_2020.2-3_arm64.deb",
      "https://archive.debian.org/debian/pool/main/q/qhull/libqhull8.0_2020.2-3_arm64.deb",
    ],
    bytes: 234004,
    sha256: "e42e31c799c6017158dcc6b5fce9ccc68550b54255df50f52c947a34f2a63943",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libqhull.so.8.0.2", dest: "lib/libqhull.so.8.0", mode: 0o755 },
      { exact: "usr/share/doc/libqhull8.0/copyright", dest: "LICENSES/libqhull8.0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/q/qrupdate/libqrupdate1_1.1.2-4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/q/qrupdate/libqrupdate1_1.1.2-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/q/qrupdate/libqrupdate1_1.1.2-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/q/qrupdate/libqrupdate1_1.1.2-4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/q/qrupdate/libqrupdate1_1.1.2-4_arm64.deb",
    ],
    bytes: 30340,
    sha256: "c2ba5fc604845602332d338f74e711ab2b3a7a95336e4d39283d1963cf6ac932",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libqrupdate.so.1.1", dest: "lib/libqrupdate.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libqrupdate1/copyright", dest: "LICENSES/libqrupdate1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
    ],
    bytes: 160276,
    sha256: "500c3cdc00dcaea2c4ed736e00bfcb6cb43c3415e808566c5dfa266dbfc0c5e5",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libreadline.so.8.1", dest: "lib/libreadline.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libreadline8/copyright", dest: "LICENSES/libreadline8_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
    ],
    bytes: 59364,
    sha256: "a3a1a6e4b02bcd3254e932b1972ed744082fd7dd5cc1545eec3dd3d539ce6c93",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/librtmp.so.1", dest: "lib/librtmp.so.1", mode: 0o755 },
      { exact: "usr/share/doc/librtmp1/copyright", dest: "LICENSES/librtmp1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
    ],
    bytes: 105104,
    sha256: "fc4c943224b8fb6aaa86439ff60dcec4ca1aeb4730f121e594c68a37b3e0c88f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsasl2.so.2.0.25", dest: "lib/libsasl2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsasl2-2/copyright", dest: "LICENSES/libsasl2-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
    ],
    bytes: 150468,
    sha256: "35d5bc7a9c7b7b9eabca475598142cd2dad24118e78822670b928ab07d2a3ba4",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssh2.so.1.0.1", dest: "lib/libssh2.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libssh2-1/copyright", dest: "LICENSES/libssh2-1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libsuitesparseconfig5_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libsuitesparseconfig5_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libsuitesparseconfig5_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libsuitesparseconfig5_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libsuitesparseconfig5_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 22792,
    sha256: "47a7a8f23418e613b7e9a73b7099787bd58ced8148dc9a57fdbedf144b35081e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsuitesparseconfig.so.5.8.1", dest: "lib/libsuitesparseconfig.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libsuitesparseconfig5/copyright", dest: "LICENSES/libsuitesparseconfig5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/sundials/libsundials-ida4_4.1.0+dfsg-4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/sundials/libsundials-ida4_4.1.0+dfsg-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/sundials/libsundials-ida4_4.1.0+dfsg-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/sundials/libsundials-ida4_4.1.0+dfsg-4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/sundials/libsundials-ida4_4.1.0+dfsg-4_arm64.deb",
    ],
    bytes: 63108,
    sha256: "117b3e8406426c3016cec58d8b44889b346a7d051216fbe3bba8bd7385c78402",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsundials_ida.so.4.1.0", dest: "lib/libsundials_ida.so.4", mode: 0o755 },
      { exact: "usr/share/doc/libsundials-ida4/copyright", dest: "LICENSES/libsundials-ida4_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/sundials/libsundials-sunlinsol2_4.1.0+dfsg-4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/sundials/libsundials-sunlinsol2_4.1.0+dfsg-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/sundials/libsundials-sunlinsol2_4.1.0+dfsg-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/sundials/libsundials-sunlinsol2_4.1.0+dfsg-4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/sundials/libsundials-sunlinsol2_4.1.0+dfsg-4_arm64.deb",
    ],
    bytes: 53160,
    sha256: "ebd3e547cd8f7af0489ea3932e2f21bd94fb0dbe1d12c1e57760ab2ba82e0555",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsundials_sunlinsolklu.so.2.1.0", dest: "lib/libsundials_sunlinsolklu.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsundials-sunlinsol2/copyright", dest: "LICENSES/libsundials-sunlinsol2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/sundials/libsundials-sunmatrix2_4.1.0+dfsg-4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/sundials/libsundials-sunmatrix2_4.1.0+dfsg-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/sundials/libsundials-sunmatrix2_4.1.0+dfsg-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/sundials/libsundials-sunmatrix2_4.1.0+dfsg-4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/sundials/libsundials-sunmatrix2_4.1.0+dfsg-4_arm64.deb",
    ],
    bytes: 25040,
    sha256: "d13bdedd22d635b5e763ebd70b043fd4bb982b963f9ff40d40fd4a549e0142e2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsundials_sunmatrixsparse.so.2.1.0", dest: "lib/libsundials_sunmatrixsparse.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsundials-sunmatrix2/copyright", dest: "LICENSES/libsundials-sunmatrix2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/liba/libaec/libsz2_1.0.4-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/liba/libaec/libsz2_1.0.4-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/liba/libaec/libsz2_1.0.4-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/liba/libaec/libsz2_1.0.4-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/liba/libaec/libsz2_1.0.4-1_arm64.deb",
    ],
    bytes: 6736,
    sha256: "8ed09313ff4408291fd0e3942b4129280babf882f2d3fe8ba48aac4be6def051",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsz.so.2.0.1", dest: "lib/libsz.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsz2/copyright", dest: "LICENSES/libsz2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u1_arm64.deb",
    ],
    bytes: 53276,
    sha256: "f469147bbd3969055c51fc661c9aa0d56d48eccd070d233f1424b0d8b3f29295",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtasn1.so.6.6.0", dest: "lib/libtasn1.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtasn1-6/copyright", dest: "LICENSES/libtasn1-6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/t/tiff/libtiff5_4.2.0-1+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/tiff/libtiff5_4.2.0-1+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/tiff/libtiff5_4.2.0-1+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/tiff/libtiff5_4.2.0-1+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/t/tiff/libtiff5_4.2.0-1+deb11u5_arm64.deb",
    ],
    bytes: 277728,
    sha256: "6896296ef6193ff77434c5d1d09dd9a333633f7a208ab1cc7de3b286d2d45824",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtiff.so.5.6.0", dest: "lib/libtiff.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libtiff5/copyright", dest: "LICENSES/libtiff5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
    ],
    bytes: 336124,
    sha256: "58027c991756930a2abb2f87a829393d3fdbfb76f4eca9795ef38ea2b0510e27",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libtinfo.so.6.2", dest: "lib/libtinfo.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtinfo6/copyright", dest: "LICENSES/libtinfo6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/s/suitesparse/libumfpack5_5.8.1+dfsg-2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/s/suitesparse/libumfpack5_5.8.1+dfsg-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/suitesparse/libumfpack5_5.8.1+dfsg-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/suitesparse/libumfpack5_5.8.1+dfsg-2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/s/suitesparse/libumfpack5_5.8.1+dfsg-2_arm64.deb",
    ],
    bytes: 200556,
    sha256: "36ebff6972412e0be3982801b466f44cf987f09035a31806ef78771fa2370914",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libumfpack.so.5.7.9", dest: "lib/libumfpack.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libumfpack5/copyright", dest: "LICENSES/libumfpack5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
    ],
    bytes: 372448,
    sha256: "53ff395ea4d8cf17c52155a452a0dc15af0ee2fa5cb3b0085b9c7335de8d5f7f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libunistring.so.2.1.0", dest: "lib/libunistring.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libunistring2/copyright", dest: "LICENSES/libunistring2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
    ],
    bytes: 83444,
    sha256: "2b3df73a725c3fe4ec8565ec04124e556122370fc63fd7886f7dfa25092df0ba",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libuuid.so.1.3.0", dest: "lib/libuuid.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libuuid1/copyright", dest: "LICENSES/libuuid1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
    ],
    bytes: 243732,
    sha256: "edeb260e528fecae77457a63a468e55837a98079fdd7f1e20e9813c358f8c755",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwebp.so.6.0.2", dest: "lib/libwebp.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libwebp6/copyright", dest: "LICENSES/libwebp6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwebp/libwebpmux3_0.6.1-2.1+deb11u2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwebp/libwebpmux3_0.6.1-2.1+deb11u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwebp/libwebpmux3_0.6.1-2.1+deb11u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwebp/libwebpmux3_0.6.1-2.1+deb11u2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libw/libwebp/libwebpmux3_0.6.1-2.1+deb11u2_arm64.deb",
    ],
    bytes: 96732,
    sha256: "d51a27de565b736ba5a4a443399beb692d5aaf0c488b7f014c94f5e5c7f5bf31",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwebpmux.so.3.0.1", dest: "lib/libwebpmux.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libwebpmux3/copyright", dest: "LICENSES/libwebpmux3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libw/libwmf/libwmf0.2-7_0.2.8.4-17_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libw/libwmf/libwmf0.2-7_0.2.8.4-17_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libw/libwmf/libwmf0.2-7_0.2.8.4-17_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libw/libwmf/libwmf0.2-7_0.2.8.4-17_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libw/libwmf/libwmf0.2-7_0.2.8.4-17_arm64.deb",
    ],
    bytes: 152548,
    sha256: "e8be6ca66a85baefee99226ee71c53a588b83d535054ed7fffbcf8f5e2f522d2",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwmflite-0.2.so.7.0.1", dest: "lib/libwmflite-0.2.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libwmf0.2-7/copyright", dest: "LICENSES/libwmf0.2-7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
    ],
    bytes: 743576,
    sha256: "1ddb1a4d3dbdaeac8fd8d0009a27e6453b15d97362fdd1d3efb1d5f577364f30",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libX11.so.6.4.0", dest: "lib/libX11.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libx11-6/copyright", dest: "LICENSES/libx11-6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
    ],
    bytes: 19696,
    sha256: "36c2bf400641a80521093771dc2562c903df4065f9eb03add50d90564337ea6c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXau.so.6.0.0", dest: "lib/libXau.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxau6/copyright", dest: "LICENSES/libxau6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
    ],
    bytes: 138164,
    sha256: "48f82b65c93adb7af7757961fdd2730928316459f008d767b7104a56bc20a8f1",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb.so.1.1.0", dest: "lib/libxcb.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libxcb1/copyright", dest: "LICENSES/libxcb1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
    ],
    bytes: 25358,
    sha256: "e92569ac33247261aa09adfadc34ced3994ac301cf8b58de415a2d5dbf15ccfc",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXdmcp.so.6.0.0", dest: "lib/libXdmcp.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxdmcp6/copyright", dest: "LICENSES/libxdmcp6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
    ],
    bytes: 51620,
    sha256: "57237ecf54662372e206b154c0ab6096e05955e048552575b45d3ad14a6ff6e5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXext.so.6.4.0", dest: "lib/libXext.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxext6/copyright", dest: "LICENSES/libxext6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxml2/libxml2_2.9.10+dfsg-6.7+deb11u4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libx/libxml2/libxml2_2.9.10+dfsg-6.7+deb11u4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libx/libxml2/libxml2_2.9.10+dfsg-6.7+deb11u4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libx/libxml2/libxml2_2.9.10+dfsg-6.7+deb11u4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libx/libxml2/libxml2_2.9.10+dfsg-6.7+deb11u4_arm64.deb",
    ],
    bytes: 629464,
    sha256: "ccd9f449fa88827258bd51eeb8d5f6f33719df290f157c2b0be3c527a6ee45aa",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxml2.so.2.9.10", dest: "lib/libxml2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libxml2/copyright", dest: "LICENSES/libxml2_copyright", mode: 0o644 },
    ],
  },
];
