// 外置 LaTeX（XeLaTeX + ctex 中文排版，Debian 11 bullseye 官方包，TeX Live 2020）的包清单。
// 借外置 Python 的 python3.13 运行（runtime / requires: python；默认 glibc 2.31 套）。
//
// 由 tools/build-latex-packages.py 生成，不要手改：要改规矩改生成器，再重新生成：
//   python3 -I tools/build-latex-packages.py            生成（缓存里没有的 .deb 从公开源下载）
//   python3 -I tools/build-latex-packages.py --check    只核对、不联网
//
// 形态（1.7.5；只做 LaTeX 自身，不改共享文件）：
//   · 安装器用现有 archive: "files" + extraPackages：
//       LATEX_PAYLOAD_PACKAGES（8 个宏包 / 字体包）整包下载、校验后原样落到工具目录 payload/debs/（只读载荷留底）；
//       LATEX_RUNTIME_PACKAGES（15 个运行时包 = texlive-binaries + 闭包里的 14 个库包）只取
//       bin/xelatex、bin/xdvipdfmx、bin/kpsewhich 和 lib/<SONAME>，解完删 .deb；
//   · 首次项目运行（或换项目 / 清理项目依赖后）：bin/latex_main.py 用 Python 标准库 ar + tar 把 payload/debs
//     离线解到 $ZCODE_CLI_DEPS（latex-texmf），生成 fonts.conf、ls-R，第一次编译时生成 xelatex.fmt；
//     换项目 / 清理后离线重新解，不自动删旧数据（例外：清掉冒充 pzdr.tfm 的旧补丁副本、重生成被手改的 ls-R）。
//
// 来源：每个包四个公开来源（按顺序），哪个来源下回来的都照样按 bytes / sha256 核对：
//   https://mirrors.huaweicloud.com/debian/
//   https://mirrors.tuna.tsinghua.edu.cn/debian/
//   https://mirror.nju.edu.cn/debian/
//   https://archive.debian.org/debian/
//   不自己托管，不用任何私有存储。
//
// 真实依赖闭包（按 ELF DT_NEEDED 从 bin/xelatex、bin/xdvipdfmx、bin/kpsewhich 递归算，不写死）：
//   xetex 要 libharfbuzz / libgraphite2 / libicuuc / libTECkit / libpng16 / libz / libfontconfig / libfreetype /
//   libkpathsea / libstdc++ / libm / libgcc_s / libc / ld-linux；libharfbuzz -> libglib-2.0 -> libpcre.so.3；
//   libfontconfig -> libfreetype / libexpat.so.1 / libuuid.so.1 / libpthread / libc；libfreetype -> libpng16 / libz /
//   libbrotlidec -> libbrotlicommon；libicuuc -> libicudata；xdvipdfmx -> libkpathsea / libpng16 / libz / libpaper。
//   结果：14 个库包、16 个 .so（libTECkit.so.0、libbrotlicommon.so.1、libbrotlidec.so.1、libexpat.so.1、libfontconfig.so.1、libfreetype.so.6、libglib-2.0.so.0、libgraphite2.so.3、libharfbuzz.so.0、libicudata.so.67、libicuuc.so.67、libkpathsea.so.6、libpaper.so.1、libpcre.so.3、libpng16.so.16、libuuid.so.1）。
//   说明：02/06 列的 13 个库里有 libpcre2-8-0（trixie glib 用的）；bullseye 的 libglib-2.0 用 libpcre3。
//   09 真机记录里的 7 个遗漏包里 libuuid1 / libexpat1 / libpcre3 在真实闭包里；libffi7 / libmount1 /
//   libselinux1 / libblkid1 只有把 libglib2.0-0 包里没被 NEEDED 的 libgio / libgobject 也带上时才出现，
//   生成器按真实闭包不取（libpcre2-8-0 同样不取）。App 自带的 engine/glibc/ 2.31 提供：libc.so.6、libdl.so.2、libgcc_s.so.1、libm.so.6、libpthread.so.0、libstdc++.so.6、libz.so.1。
//
// 装好之后的布局（files/cli/latex/）：
//   bin/latex_main.py              入口脚本（附件；由外置 Python -I 运行）
//   bin/xelatex                    真 ELF（texlive-binaries 的 usr/bin/xetex 改名）
//   bin/xdvipdfmx                  真 ELF（usr/bin/xdvipdfmx）
//   bin/kpsewhich                  真 ELF（usr/bin/kpsewhich，排错查宏包用）
//   lib/<SONAME>                   16 个依赖库（真文件，按 SONAME 落盘，没有软链）
//   payload/debs/*.deb             8 个载荷 .deb（只读；首次项目运行时离线解到项目依赖目录）
//   LICENSES/<包>_copyright        23 个包的 copyright 原文（附件）
//   locale/C.UTF-8/                12 个 C.UTF-8 locale 文件（附件）
//   share/latex/deps-manifest.json 载荷解包清单 + 规则（附件，生成器产出）
//   share/latex/fonts.conf.in      字体配置模板（附件，手写）
//   share/latex/templates/ctexart.tex 最小中文模板（附件，手写）
//   SOURCES.txt                    来源、版本、哈希、闭包说明（附件）
//
// 首次项目运行后在 $ZCODE_CLI_DEPS（latex-texmf）里：
//   share/texlive/texmf-dist/**    载荷解出的宏包 / 字体 / web2c / dvipdfmx / ls-R
//   var/texmf/web2c/xelatex.fmt    首次编译生成（材料平板实测约 1.6 秒；本仓库未重新实测，不夸大）
//   etc/fonts/fonts.conf           按 fonts.conf.in 生成，FONTCONFIG_FILE 指它
//   var/fontconfig-cache/          fontconfig 缓存（可写）
//   .zcode-latex-deps.json         解包完成标记（manifest 哈希 / 文件数 / 字节数）
//
// 主线清单要求（depsSubdir / depsEnv 精确值；env 里放 LC_ALL；launch 走 Python 模式）：
//   depsSubdir: "latex-texmf"
//   depsEnv:
//     TEXMFROOT: {deps}/share/texlive
//     TEXMFDIST: {deps}/share/texlive/texmf-dist
//     TEXMF: {deps}/share/texlive/texmf-dist
//     TEXMFVAR: {deps}/var/texmf
//     TEXFORMATS: {deps}/var/texmf/web2c
//     TEXMFCNF: {deps}/share/texlive/texmf-dist/web2c
//     FONTCONFIG_FILE: {deps}/etc/fonts/fonts.conf
//   env: { LC_ALL: "C.UTF-8" }
//   launch: { mode: "python", program: "bin/python3.13", main: "bin/latex_main.py", args: ["-I"], defaults: [] }
//   runtime / requires: "python"（runtime-launch.mjs / cli-tools.mjs / run.mjs 的 Python 模式，
//   以及 install.mjs / guard-rules.cjs / tools/native/zctool.c 的规则形状均已对齐）
//
// 数字怎么来的（生成器从 .deb 和附件现算，不是估的）：
//   包数 23 = 载荷 8 + 运行时 15（texlive-binaries + 14 个闭包库包）。
//   LATEX_DOWNLOAD_BYTES = 127336340    23 个 .deb 的字节数之和（Packages 索引的 Size）。
//     = 载荷 106229464 + 运行时 21106876。
//   LATEX_INSTALLED_BYTES = 147734115
//     = 载荷整包 106229464 + 运行时取的文件 38592824（19 个）+ 附件 2911827（40 个文件）。
//   LATEX_INSTALLED_FILES = 67    = 载荷 8 个 .deb + 运行时取 19 个文件 + 附件 40 个。
//   LATEX_RUNTIME_INSTALLED_BYTES = 38592824
//   LATEX_SUPPORT_BYTES = 2911827
//   LATEX_SUPPORT_FILES = 40
//   LATEX_DEPS_EXTRACTED_BYTES = 90840016    = 载荷 8 个 .deb 按规则解出的普通文件字节数（首次项目运行写进项目依赖目录）。
//   LATEX_DEPS_EXTRACTED_FILES = 6241    = 解出的普通文件数；另有 219 条软链跳过不落盘。
//   LATEX_PACKAGES_SHA256 = da942c08783a77ce460f1e22345f58b1a2036bbf00f20b53be46882e9ed16a0a
//     整组包的指纹：按清单顺序（载荷 8 + 运行时 15）把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256。
//
// 支持的宏包以载荷实际内容为准：ctex（ctexart / ctexbook / ctexrep、Fandol 默认字体）、latex-base & recommended
// （amsmath / amssymb / amsfonts / geometry / hyperref / graphicx / booktabs / listings / xcolor / fancyhdr / caption /
// mathtools / microtype / float / setspace / polyglossia / pdfpages / xeCJK / xunicode / fontspec 等）；
// hyperref 的 XeTeX 驱动无条件加载 pzdr.tfm，已由 texlive-fonts-recommended 载荷带真实 TFM。
// 不支持（载荷里没有）：tikz / pgf、tcolorbox、enumitem、biblatex、multirow、makecell、siunitx、titlesec、tocloft、
// xurl、cleveref 等；没有 pdflatex / lualatex / bibtex / tlmgr / Perl。
//
// 没验的：电脑上只做静态核对（ELF、闭包、符号版本、包哈希、解包规则）；真机解包、xelatex.fmt 生成、ctex 编译、
// 窄权限、16 KB 页都要真机验；安装器对 files + extraPackages 的进度 / 空间预检已把 extraPackages 一并计入。

export const LATEX_VERSION = "2020.20210202-3";
export const LATEX_TEXLIVE_VERSION = "2020";
export const LATEX_PACKAGES_SHA256 = "da942c08783a77ce460f1e22345f58b1a2036bbf00f20b53be46882e9ed16a0a";
export const LATEX_DOWNLOAD_BYTES = 127336340;
export const LATEX_PAYLOAD_DOWNLOAD_BYTES = 106229464;
export const LATEX_RUNTIME_DOWNLOAD_BYTES = 21106876;
export const LATEX_RUNTIME_INSTALLED_BYTES = 38592824;
export const LATEX_SUPPORT_BYTES = 2911827;
export const LATEX_SUPPORT_FILES = 40;
export const LATEX_INSTALLED_BYTES = 147734115;
export const LATEX_INSTALLED_FILES = 67;
export const LATEX_DEPS_EXTRACTED_BYTES = 90840016;
export const LATEX_DEPS_EXTRACTED_FILES = 6241;
export const LATEX_DEPS_SUBDIR = "latex-texmf";
export const LATEX_DEPS_ENV = Object.freeze({
  TEXMFROOT: "{deps}/share/texlive",
  TEXMFDIST: "{deps}/share/texlive/texmf-dist",
  TEXMF: "{deps}/share/texlive/texmf-dist",
  TEXMFVAR: "{deps}/var/texmf",
  TEXFORMATS: "{deps}/var/texmf/web2c",
  TEXMFCNF: "{deps}/share/texlive/texmf-dist/web2c",
  FONTCONFIG_FILE: "{deps}/etc/fonts/fonts.conf",
});
export const LATEX_ENV = Object.freeze({ LC_ALL: "C.UTF-8" });

// 8 个载荷包（archive: "files" 的 packages 形状：{ file, urls, bytes, sha256, dest }）。
export const LATEX_PAYLOAD_PACKAGES = Object.freeze([
  {
    file: "pool/main/t/texlive-base/texlive-base_2020.20210202-3_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-base/texlive-base_2020.20210202-3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-base/texlive-base_2020.20210202-3_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-base/texlive-base_2020.20210202-3_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-base/texlive-base_2020.20210202-3_all.deb",
    ],
    bytes: 20842444,
    sha256: "79f084832a40e29f281ebc6f3e66a8f641bbb93c3ae7b45179b08b0168b7a785",
    dest: "payload/debs/texlive-base_2020.20210202-3_all.deb",
  },
  {
    file: "pool/main/t/texlive-base/texlive-latex-base_2020.20210202-3_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-base/texlive-latex-base_2020.20210202-3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-base/texlive-latex-base_2020.20210202-3_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-base/texlive-latex-base_2020.20210202-3_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-base/texlive-latex-base_2020.20210202-3_all.deb",
    ],
    bytes: 1119676,
    sha256: "3b5431c79e2758eed85858e42479e75d4fc69f2649ab787c4d3750b58bceea16",
    dest: "payload/debs/texlive-latex-base_2020.20210202-3_all.deb",
  },
  {
    file: "pool/main/t/texlive-base/texlive-latex-recommended_2020.20210202-3_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-base/texlive-latex-recommended_2020.20210202-3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-base/texlive-latex-recommended_2020.20210202-3_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-base/texlive-latex-recommended_2020.20210202-3_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-base/texlive-latex-recommended_2020.20210202-3_all.deb",
    ],
    bytes: 14502668,
    sha256: "57d8c79223adc451dd8dbe028601a8610a9e795b2cd799aed2dd89caf9bf0957",
    dest: "payload/debs/texlive-latex-recommended_2020.20210202-3_all.deb",
  },
  {
    file: "pool/main/t/texlive-base/texlive-xetex_2020.20210202-3_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-base/texlive-xetex_2020.20210202-3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-base/texlive-xetex_2020.20210202-3_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-base/texlive-xetex_2020.20210202-3_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-base/texlive-xetex_2020.20210202-3_all.deb",
    ],
    bytes: 12542520,
    sha256: "e6e87a414abdff8deb9978bc07310df475cc8819dd6f3bdf9ddacf9c5c231b3f",
    dest: "payload/debs/texlive-xetex_2020.20210202-3_all.deb",
  },
  {
    file: "pool/main/t/texlive-lang/texlive-lang-cjk_2020.20210202-2_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-lang/texlive-lang-cjk_2020.20210202-2_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-lang/texlive-lang-cjk_2020.20210202-2_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-lang/texlive-lang-cjk_2020.20210202-2_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-lang/texlive-lang-cjk_2020.20210202-2_all.deb",
    ],
    bytes: 1165780,
    sha256: "db951f96eaf3d489bba95414d91748f89d0d496751a6c69eabe983d3b9e6a74f",
    dest: "payload/debs/texlive-lang-cjk_2020.20210202-2_all.deb",
  },
  {
    file: "pool/main/t/texlive-lang/texlive-lang-chinese_2020.20210202-2_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-lang/texlive-lang-chinese_2020.20210202-2_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-lang/texlive-lang-chinese_2020.20210202-2_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-lang/texlive-lang-chinese_2020.20210202-2_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-lang/texlive-lang-chinese_2020.20210202-2_all.deb",
    ],
    bytes: 46513940,
    sha256: "e2d39009242cb8b745aa58cc5cfb44943809ab2a17afee8dbe46f46abb16cc25",
    dest: "payload/debs/texlive-lang-chinese_2020.20210202-2_all.deb",
  },
  {
    file: "pool/main/l/lmodern/fonts-lmodern_2.004.5-6.1_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/l/lmodern/fonts-lmodern_2.004.5-6.1_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/l/lmodern/fonts-lmodern_2.004.5-6.1_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/l/lmodern/fonts-lmodern_2.004.5-6.1_all.deb",
      "https://archive.debian.org/debian/pool/main/l/lmodern/fonts-lmodern_2.004.5-6.1_all.deb",
    ],
    bytes: 4540324,
    sha256: "9c4083207f4dc66f8d2c70d2bbe53eabcbed082ba8ed87f63450708237417387",
    dest: "payload/debs/fonts-lmodern_2.004.5-6.1_all.deb",
  },
  {
    file: "pool/main/t/texlive-base/texlive-fonts-recommended_2020.20210202-3_all.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-base/texlive-fonts-recommended_2020.20210202-3_all.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-base/texlive-fonts-recommended_2020.20210202-3_all.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-base/texlive-fonts-recommended_2020.20210202-3_all.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-base/texlive-fonts-recommended_2020.20210202-3_all.deb",
    ],
    bytes: 5002112,
    sha256: "525f68bdc5f36ae9352dde618f8a2daa42df09ddbfaa4d7ed4f26dab5305c6b7",
    dest: "payload/debs/texlive-fonts-recommended_2020.20210202-3_all.deb",
  },
]);

// 运行时 15 个包（extraPackages 形状：{ file, urls, bytes, sha256, pick }；pick 只取真文件、按 SONAME 落 lib/）。
export const LATEX_RUNTIME_PACKAGES = Object.freeze([
  {
    file: "pool/main/t/texlive-bin/texlive-binaries_2020.20200327.54578-7+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-bin/texlive-binaries_2020.20200327.54578-7+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-bin/texlive-binaries_2020.20200327.54578-7+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-bin/texlive-binaries_2020.20200327.54578-7+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-bin/texlive-binaries_2020.20200327.54578-7+deb11u1_arm64.deb",
    ],
    bytes: 7568240,
    sha256: "41fcad16d2ff66823cee1fa65ca5966a1744d676c955ba0087a8d4e4fc4ecb9b",
    pick: [
      { exact: "usr/bin/xetex", dest: "bin/xelatex", mode: 0o755 },
      { exact: "usr/bin/xdvipdfmx", dest: "bin/xdvipdfmx", mode: 0o755 },
      { exact: "usr/bin/kpsewhich", dest: "bin/kpsewhich", mode: 0o755 },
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
    ],
  },
  {
    file: "pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
      "https://archive.debian.org/debian/pool/main/e/expat/libexpat1_2.2.10-2+deb11u5_arm64.deb",
    ],
    bytes: 84128,
    sha256: "8d20bfd061845bda0321d01accd6f8386ead5b1d7250a585d12b8d5fb1408ffa",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libexpat.so.1.6.12", dest: "lib/libexpat.so.1", mode: 0o755 },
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
    ],
  },
  {
    file: "pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u4_arm64.deb",
    ],
    bytes: 1289288,
    sha256: "6acd43e7296d0f1baceb582bf323fffa6ce4d428f6ee88d9ebc0a45d9001a399",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libglib-2.0.so.0.6600.8", dest: "lib/libglib-2.0.so.0", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
    ],
    bytes: 75560,
    sha256: "473362a74ba74ae630fc43675460fb5a1058564a635a301875e00f1c6f9b27cb",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgraphite2.so.3.2.1", dest: "lib/libgraphite2.so.3", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
    ],
    bytes: 1444764,
    sha256: "d9f0345391cc661503d1508ccd318b3db48add354e706cf9d66fa16bf99e2d03",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libharfbuzz.so.0.20704.0", dest: "lib/libharfbuzz.so.0", mode: 0o755 },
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
    ],
  },
  {
    file: "pool/main/t/texlive-bin/libkpathsea6_2020.20200327.54578-7+deb11u1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/texlive-bin/libkpathsea6_2020.20200327.54578-7+deb11u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/texlive-bin/libkpathsea6_2020.20200327.54578-7+deb11u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/texlive-bin/libkpathsea6_2020.20200327.54578-7+deb11u1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/t/texlive-bin/libkpathsea6_2020.20200327.54578-7+deb11u1_arm64.deb",
    ],
    bytes: 169612,
    sha256: "5a1c8c80a5f7b274841199a9a95692d51548b64356e3cef51cc3a33ab3c95095",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkpathsea.so.6.3.2", dest: "lib/libkpathsea.so.6", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/libp/libpaper/libpaper1_1.1.28+b1_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/libp/libpaper/libpaper1_1.1.28+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libp/libpaper/libpaper1_1.1.28+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libp/libpaper/libpaper1_1.1.28+b1_arm64.deb",
      "https://archive.debian.org/debian/pool/main/libp/libpaper/libpaper1_1.1.28+b1_arm64.deb",
    ],
    bytes: 21364,
    sha256: "434b598249ceb4dda0eafd5d098bf53ae6b14aff3414419dc9285bb39b8f58cf",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpaper.so.1.1.2", dest: "lib/libpaper.so.1", mode: 0o755 },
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
    ],
  },
  {
    file: "pool/main/t/teckit/libteckit0_2.5.10+ds1-3_arm64.deb",
    urls: [
      "https://mirrors.huaweicloud.com/debian/pool/main/t/teckit/libteckit0_2.5.10+ds1-3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/t/teckit/libteckit0_2.5.10+ds1-3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/t/teckit/libteckit0_2.5.10+ds1-3_arm64.deb",
      "https://archive.debian.org/debian/pool/main/t/teckit/libteckit0_2.5.10+ds1-3_arm64.deb",
    ],
    bytes: 292644,
    sha256: "0bb9ce0ca1df8e13895b6dff590e2c0cd91f1cc0fa32527543613b322b74d5b5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libTECkit.so.0.0.0", dest: "lib/libTECkit.so.0", mode: 0o755 },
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
    ],
  },
]);
