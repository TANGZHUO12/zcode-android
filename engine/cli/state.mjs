// CLI 环境：能装哪些工具（清单）、已经装了哪些（注册表）、开关标记、各自的目录。1.6.7。
//
// 目录（都在 App 私有目录里）：
//   files/cli/<名字>/            程序本体（护栏里是受保护目录：模型只读，装和删由引擎做）
//   files/cli/.disabled/<名字>   停用标记（0 字节文件；存在才算停用，老用户升级不会被误拦）
//   files/cli-home/<名字>/       这个工具自己的家（凭据、缓存；护栏里是秘密目录，模型连读都不许，
//                                只有这个工具的进程能读写——见 guard.c 的 cliHome 例外）
//   files/cli/registry.json      已装的清单（名字、版本、装的时间、入口、开关、档位、随行技能）
//
// 清单（CATALOG）是**精选目录**：只能按名字装，不能传任意网址。所有来源下下来的包都要过 sha256 和字节数校验。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// 科学计算（外置 GNU Octave 6.2.0）的包清单：由 tools/build-octave-packages.py 生成（89 个 Debian 11 的 .deb、每个包取哪些文件），不要手改。
import { OCTAVE_DOWNLOAD_BYTES, OCTAVE_INSTALLED_BYTES, OCTAVE_PACKAGES, OCTAVE_PACKAGES_SHA256 } from "./octave-packages.mjs";
// 外置 PHP 8.4（Debian 13 官方包）的包清单：由 tools/build-php-packages.py 生成（83 个 Debian 13 的 .deb、每个包取哪些文件），不要手改。
import { PHP_DOWNLOAD_BYTES, PHP_INSTALLED_BYTES, PHP_PACKAGES, PHP_PACKAGES_SHA256 } from "./php-packages.mjs";
// ImageMagick（外置，Debian 13 官方包，带 Ghostscript）的包清单：由 tools/build-imagemagick-packages.py 生成（111 个 .deb、每个包取哪些文件），不要手改。
import { IMAGEMAGICK_DOWNLOAD_BYTES, IMAGEMAGICK_INSTALLED_BYTES, IMAGEMAGICK_PACKAGES, IMAGEMAGICK_PACKAGES_SHA256 } from "./imagemagick-packages.mjs";
// 外置 SQLLine（1.7.4，借外置 JDK 的 java 运行）的包清单：由 tools/build-sqlline-packages.py 生成（四个 jar + 从 jar 里取出的原生库），不要手改。
import {
  SQLLINE_CLASSPATH,
  SQLLINE_DOWNLOAD_BYTES,
  SQLLINE_INSTALLED_BYTES,
  SQLLINE_NATIVE_EXTRACT,
  SQLLINE_PACKAGES,
  SQLLINE_VERSION,
} from "./sqlline-packages.mjs";
// 外置 SSH（OpenSSH 客户端，Debian 13 官方包）的包清单：由 tools/build-ssh-packages.py 生成（18 个 .deb、每个包取哪些文件），不要手改。
import {
  SSH_DOWNLOAD_BYTES,
  SSH_INSTALLED_BYTES,
  SSH_PACKAGES,
  SSH_PACKAGES_SHA256,
  SSH_VERSION,
} from "./ssh-packages.mjs";
// 外置 OCR / LaTeX（1.7.5，两个都借外置 Python）：包清单由各自生成器产出，不要手改。
import { OCR_DOWNLOAD_BYTES, OCR_INSTALLED_BYTES, OCR_PACKAGES, OCR_PACKAGES_SHA256, OCR_VERSION } from "./ocr-packages.mjs";
import {
  LATEX_DEPS_ENV,
  LATEX_DEPS_SUBDIR,
  LATEX_DOWNLOAD_BYTES,
  LATEX_ENV,
  LATEX_INSTALLED_BYTES,
  LATEX_PACKAGES_SHA256,
  LATEX_PAYLOAD_PACKAGES,
  LATEX_RUNTIME_PACKAGES,
  LATEX_VERSION,
} from "./latex-packages.mjs";
// 外置 Pandoc（Debian 13 官方包）的包清单：由 tools/build-pandoc-packages.py 生成（pandoc、pandoc-data 和依赖闭包的 .deb、每个包取哪些文件），不要手改。
import { PANDOC_CONTENT_SHA256, PANDOC_DOWNLOAD_BYTES, PANDOC_INSTALLED_BYTES, PANDOC_PACKAGES, PANDOC_REDIRECT, PANDOC_UNPACK_PEAK_BYTES } from "./pandoc-packages.mjs";

const MB = 1024 * 1024;

function makeUrls(officialUrl, mirrors = []) {
  return [officialUrl, ...mirrors];
}


const LIBTV_URL = "https://liblibai-web-static.liblib.cloud/cli/1.2.0/libtv-linux-arm64.zip";
const LIBTV_MIRRORS = [];

const PYTHON_URL =
  "https://github.com/astral-sh/python-build-standalone/releases/download/20261211/cpython-3.13.18%2B20261211-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz";
// 备用来源：GitHub 的加速镜像，地址是「镜像站 + 官方地址」。gh-proxy.org 是 2026-12-16 实测最快的（下同一个包比另外
// 两个快约 40 倍），放最前面；ghproxy.net / gh-proxy.com 慢一些但也能下、返回的字节和官方地址一致（下载后照样按
// sha256 和字节数核对，对不上就删包换下一个来源）。国内手机上直连 GitHub Releases 常常下不动。
const PYTHON_MIRRORS = [`https://gh-proxy.org/${PYTHON_URL}`, `https://ghproxy.net/${PYTHON_URL}`, `https://gh-proxy.com/${PYTHON_URL}`];

const FFMPEG_URL =
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-linuxarm64-gpl-9.1.tar.xz";
const FFMPEG_MIRRORS = [`https://gh-proxy.org/${FFMPEG_URL}`, `https://ghproxy.net/${FFMPEG_URL}`, `https://gh-proxy.com/${FFMPEG_URL}`];

// curl：Debian 11 的 27 个二进制包 + base-files（只为取通用许可全文），不自己托管——安装时在设备上直接从
// Debian 官方归档（archive.debian.org）和国内镜像站下载。每个包各自一组多源地址，每个来源都要过字节数和
// sha256 核对（来源可以换、校验不能省）。Bullseye 已停止维护，安全源的包只在归档站和镜像的 debian-archive
// 上有；2026-12-15 实测下面 3 个来源对 28 个包都是 200。想换/加镜像改两个基址数组就行。
const CURL_ARCHIVE_BASES = {
  security: [
    "https://archive.debian.org/debian-security/",
    "https://mirrors.aliyun.com/debian-archive/debian-security/",
    "https://mirrors.huaweicloud.com/debian-archive/debian-security/",
  ],
  main: [
    "https://archive.debian.org/debian/",
    "https://mirrors.aliyun.com/debian-archive/debian/",
    "https://mirrors.huaweicloud.com/debian-archive/debian/",
  ],
};
const curlPackageUrls = (pool, file) => CURL_ARCHIVE_BASES[pool].map((base) => base + file);
// 每个包：在归档里的路径、归档池、字节数、sha256、要取的文件（包内路径 → 落盘路径）。
const CURL_PACKAGES = [
  {
    pool: "security",
    file: "pool/updates/main/c/curl/curl_7.74.0-1.3+deb11u16_arm64.deb",
    bytes: 265608,
    sha256: "4d7df63b1d6364caa529d1613c5c70e49af815e4846cbcacdd185fdedb4b51e2",
    pick: [
      { exact: "usr/bin/curl", dest: "bin/curl", mode: 0o755 },
      { exact: "usr/share/doc/curl/copyright", dest: "LICENSES/curl_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/c/curl/libcurl4_7.74.0-1.3+deb11u16_arm64.deb",
    bytes: 326616,
    sha256: "1c621b8c4787c4c155c198552b4d8d47ec6e3a4cb87a371fffef790f870a476b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcurl.so.4.7.0", dest: "lib/libcurl.so.4", mode: 0o755 },
      { exact: "usr/share/doc/libcurl4/copyright", dest: "LICENSES/libcurl4_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/o/openssl/libssl1.1_1.1.1w-0+deb11u8_arm64.deb",
    bytes: 1396228,
    sha256: "0fba4e602e499c97c4b623bd56295115667c312ff583221a71b476dd6983a5e0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssl.so.1.1", dest: "lib/libssl.so.1.1", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libcrypto.so.1.1", dest: "lib/libcrypto.so.1.1", mode: 0o755 },
      { exact: "usr/share/doc/libssl1.1/copyright", dest: "LICENSES/libssl1.1_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
    bytes: 266964,
    sha256: "52ca7f90de6cb6576a0a5cf5712fc4ae7344b79c44b8a1548087fd5d92bf1f64",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlidec.so.1.0.9", dest: "lib/libbrotlidec.so.1", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libbrotlicommon.so.1.0.9", dest: "lib/libbrotlicommon.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libbrotli1/copyright", dest: "LICENSES/libbrotli1_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u3_arm64.deb",
    bytes: 74364,
    sha256: "cc931465b8e5afd330f67336a579f28d9dc72e1d065140146652279d9bded4a5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnghttp2.so.14.20.1", dest: "lib/libnghttp2.so.14", mode: 0o755 },
      { exact: "usr/share/doc/libnghttp2-14/copyright", dest: "LICENSES/libnghttp2-14_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
    bytes: 150468,
    sha256: "35d5bc7a9c7b7b9eabca475598142cd2dad24118e78822670b928ab07d2a3ba4",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssh2.so.1.0.1", dest: "lib/libssh2.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libssh2-1/copyright", dest: "LICENSES/libssh2-1_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
    bytes: 493972,
    sha256: "61ec779149f20923b30adad7bdf4732957e88a5b6a26d94b2210dfe79409959b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgcrypt.so.20.2.8", dest: "lib/libgcrypt.so.20", mode: 0o755 },
      { exact: "usr/share/doc/libgcrypt20/copyright", dest: "LICENSES/libgcrypt20_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
    bytes: 74576,
    sha256: "d1116f4281d6db35279799a21051e0d0e2600d110d7ee2b95b3cca6bec28067c",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libgpg-error.so.0.29.0", dest: "lib/libgpg-error.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libgpg-error0/copyright", dest: "LICENSES/libgpg-error0_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
    bytes: 85288,
    sha256: "0d2e6d39bf65f16861f284be567c1a6c5d4dc6b54dcfdf9dba631546ff4e6796",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libidn2.so.0.3.7", dest: "lib/libidn2.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libidn2-0/copyright", dest: "LICENSES/libidn2-0_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
    bytes: 372448,
    sha256: "53ff395ea4d8cf17c52155a452a0dc15af0ee2fa5cb3b0085b9c7335de8d5f7f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libunistring.so.2.1.0", dest: "lib/libunistring.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libunistring2/copyright", dest: "LICENSES/libunistring2_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
    bytes: 57080,
    sha256: "12637647316e770c37a4bfec7aef27ed472f2850b5f59dd508505dda32519584",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpsl.so.5.3.2", dest: "lib/libpsl.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libpsl5/copyright", dest: "LICENSES/libpsl5_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u8_arm64.deb",
    bytes: 156564,
    sha256: "06579dd253a284c87f60cc421d531efeaab54341abab6f3abdacc96796dcdfe6",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgssapi_krb5.so.2.2", dest: "lib/libgssapi_krb5.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libgssapi-krb5-2/copyright", dest: "LICENSES/libgssapi-krb5-2_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/e/e2fsprogs/libcom-err2_1.46.2-2+deb11u1_arm64.deb",
    bytes: 74148,
    sha256: "e2e8d7bd8b4edcc20f4fcee0db1ab50d81c7879e17b58a62fe96974d414a6e11",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libcom_err.so.2.1", dest: "lib/libcom_err.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcom-err2/copyright", dest: "LICENSES/libcom-err2_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/k/krb5/libk5crypto3_1.18.3-6+deb11u8_arm64.deb",
    bytes: 115364,
    sha256: "366d6fb7b17507d56818f2c41774d13df3831deee86b927eec417cfc250da8b5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libk5crypto.so.3.1", dest: "lib/libk5crypto.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libk5crypto3/copyright", dest: "LICENSES/libk5crypto3_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/k/krb5/libkrb5-3_1.18.3-6+deb11u8_arm64.deb",
    bytes: 346784,
    sha256: "22cf8b164f4c6b68ff827e61feaa2cb514835b0d4393998de68a589c448cbe50",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5.so.3.3", dest: "lib/libkrb5.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5-3/copyright", dest: "LICENSES/libkrb5-3_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/k/krb5/libkrb5support0_1.18.3-6+deb11u8_arm64.deb",
    bytes: 66004,
    sha256: "ab24fb0fa34f5fa17b5122a3469de10f967432fb32b9e6541f97990de1640643",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5support.so.0.1", dest: "lib/libkrb5support.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5support0/copyright", dest: "LICENSES/libkrb5support0_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
    bytes: 15364,
    sha256: "7101c2380ab47a3627a6fa076a149ab71078263064f936fccbd43efbaed4a2da",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libkeyutils.so.1.9", dest: "lib/libkeyutils.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libkeyutils1/copyright", dest: "LICENSES/libkeyutils1_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
    bytes: 221596,
    sha256: "4803bddc9ff915cd91d0cc4ec22c6ab5e07b213e6a44118025fdab8bfa6d20ba",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libldap_r-2.4.so.2.11.5", dest: "lib/libldap_r-2.4.so.2", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/liblber-2.4.so.2.11.5", dest: "lib/liblber-2.4.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libldap-2.4-2/copyright", dest: "LICENSES/libldap-2.4-2_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
    bytes: 105104,
    sha256: "fc4c943224b8fb6aaa86439ff60dcec4ca1aeb4730f121e594c68a37b3e0c88f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsasl2.so.2.0.25", dest: "lib/libsasl2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsasl2-2/copyright", dest: "LICENSES/libsasl2-2_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u10_arm64.deb",
    bytes: 1267852,
    sha256: "a5d731be1bb0b6de3f1a10bfbe10b9a32826972041bc4d8c61caab1d6bb5c08a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgnutls.so.30.29.1", dest: "lib/libgnutls.so.30", mode: 0o755 },
      { exact: "usr/share/doc/libgnutls30/copyright", dest: "LICENSES/libgnutls30_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
    bytes: 327844,
    sha256: "ac6e8eda3277708069bc6f03aff06dc319855d64ede9fca219938e52f92ee09c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libp11-kit.so.0.3.0", dest: "lib/libp11-kit.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libp11-kit0/copyright", dest: "LICENSES/libp11-kit0_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "security",
    file: "pool/updates/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u2_arm64.deb",
    bytes: 53604,
    sha256: "ab522eb1456a3686a1b66477a47bba08d95d9b544bcfa4ab64d54158dff05132",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtasn1.so.6.6.0", dest: "lib/libtasn1.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtasn1-6/copyright", dest: "LICENSES/libtasn1-6_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
    bytes: 20648,
    sha256: "eb748e33ae4ed46f5a4c14b7a2a09792569f2029ede319d0979c373829ba1532",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libffi.so.7.1.0", dest: "lib/libffi.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libffi7/copyright", dest: "LICENSES/libffi7_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
    bytes: 59364,
    sha256: "a3a1a6e4b02bcd3254e932b1972ed744082fd7dd5cc1545eec3dd3d539ce6c93",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/librtmp.so.1", dest: "lib/librtmp.so.1", mode: 0o755 },
      { exact: "usr/share/doc/librtmp1/copyright", dest: "LICENSES/librtmp1_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
    bytes: 541192,
    sha256: "d52619b6ff8829aa5424dfe3189dd05f22118211e69273e9576030584ffcce80",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgmp.so.10.4.1", dest: "lib/libgmp.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libgmp10/copyright", dest: "LICENSES/libgmp10_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
    bytes: 316160,
    sha256: "3e9eea5e474dd98a7de9e4c1ecfbfd6f6efb1d40bf51d6473de9713cf41d2191",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libhogweed.so.6.4", dest: "lib/libhogweed.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libhogweed6/copyright", dest: "LICENSES/libhogweed6_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
    bytes: 277252,
    sha256: "5061c931f95dc7277d95fc58bce7c17b1a95c6aa9a9aac781784f3b3dc909047",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnettle.so.8.4", dest: "lib/libnettle.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libnettle8/copyright", dest: "LICENSES/libnettle8_copyright", mode: 0o644 },
    ],
  },
  {
    pool: "main",
    file: "pool/main/b/base-files/base-files_11.1+deb11u11_arm64.deb",
    bytes: 70240,
    sha256: "439b80966a0de3946c69981723318c5729d34724e9bf64793b8b8f8237b8fca3",
    pick: [
      { exact: "usr/share/common-licenses/Apache-2.0", dest: "LICENSES/Apache-2.0", mode: 0o644 },
      { exact: "usr/share/common-licenses/GPL-2", dest: "LICENSES/GPL-2", mode: 0o644 },
      { exact: "usr/share/common-licenses/GPL-3", dest: "LICENSES/GPL-3", mode: 0o644 },
      { exact: "usr/share/common-licenses/LGPL-2", dest: "LICENSES/LGPL-2", mode: 0o644 },
      { exact: "usr/share/common-licenses/LGPL-2.1", dest: "LICENSES/LGPL-2.1", mode: 0o644 },
      { exact: "usr/share/common-licenses/LGPL-3", dest: "LICENSES/LGPL-3", mode: 0o644 },
    ],
  },
];

// 外置 R 4.5.1（1.7.0）：不自己托管，装的时候在设备上直接从公开源下 91 个官方 .deb，逐包校验（和 curl 同一个装法）。
//   · R 本体 16 个包：CRAN 的 Debian 11 仓库 bullseye-cran40（r-base-core + 15 个推荐包 boot / class / cluster / codetools /
//     foreign / kernsmooth / lattice / mass / matrix / mgcv / nlme / nnet / rpart / spatial / survival）。不要 r-base、r-recommended
//     这种只带依赖关系的空壳包。
//   · 运行库 71 个包：Debian 11（bullseye）官方归档里 R 的 ELF 实际 NEEDS 到的那些（按 NEEDED 逐层算出来的闭包）。
//     libc / libm / libz 这些 App 自带（engine/glibc），不取；Tk / tcl 那几个库不取（tcltk 包裁掉了）。X11 的 libX11 / libXt / libSM /
//     libICE 留着：R 的图形模块 R_X11.so 加载时要它们，少了每次画图 stderr 里都会多一条警告（1.7.0 真机上补的）；手机上没有显示服务器，
//     x11() 照样开不了窗口。
//   · 字体 3 个包：fonts-dejavu-core（拉丁）+ fonts-wqy-microhei、fonts-wqy-zenhei（中文，微米黑主力、正黑兜底补字形）。
//   · gcc-10-base：只为取 libgfortran / libgomp 的许可文本（那两个包自己不带 copyright 文件）。
// 每个包：{ file, urls, bytes, sha256, pick }。三个来源是同一份字节（2026-12-17 逐包实测：原 88 个包 × 3 个源字节数和 sha256 全对；后加的 3 个 X11 库也三个源核过），
// 下载后照样按 sha256 和字节数核对，对不上就删包换下一个来源。CRAN：官方（cloud.r-project.org）+ 清华 + 中科大；
// Debian：官方归档（archive.debian.org）+ 阿里云 + 华为云（curlPackageUrls）。
// pick（解包那一步做什么——下载的始终是完整的官方 .deb，裁剪在解包时自动做，用户不需要做任何事）：
//   · { exact: "包内路径", dest: "工具目录里的相对路径", mode }  取一个文件。运行库都取包里的真实文件、用 dest 改名成 soname
//     落到 lib/（解包器不落盘软链；启动器的库搜索路径里有 <工具>/lib）。
//   · { subtree: "包内前缀", dest?: "目标前缀", exclude?: [glob…] }        取一整棵子树；glob 按子树里的相对路径比（* 不跨目录、
//     ** 跨目录、? 一个字符）。窗口（R_X11.so、R_de.so、tcltk）、文档（usr/share/R/doc、share/texmf）、翻译（translations、各包的 po/）、
//     头文件（usr/share/R/include、Matrix 的 include/）就是这样不落盘的。
//   · 每个包的 copyright 文件取到 LICENSES/ 下（各依赖库的许可全文）。
// 明细就在下面这个数组里：每个包的归档路径、字节数、sha256、三个来源和取哪些文件（r-base-core 那一包的来源另外记在
// engine/cli/r-support/SOURCES.txt）。
const R_CRAN_BASES = [
  "https://cloud.r-project.org/bin/linux/debian/",
  "https://mirrors.tuna.tsinghua.edu.cn/CRAN/bin/linux/debian/",
  "https://mirrors.ustc.edu.cn/CRAN/bin/linux/debian/",
];
/** R 的某个包在三个来源上的地址：CRAN 的包走 R_CRAN_BASES，Debian 的包沿用 curlPackageUrls（官方归档 + 阿里云 + 华为云）。 */
const rPackageUrls = (pool, file) => (pool === "cran" ? R_CRAN_BASES.map((base) => base + file) : curlPackageUrls(pool, file));
const R_PACKAGES = [
  {
    file: "bullseye-cran40/r-base-core_4.5.1-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-base-core_4.5.1-1~bullseyecran.0_arm64.deb"),
    bytes: 28537588,
    sha256: "0279ffb21203bc37828e7816b832e1ba910ff7d268710acc132800d9af57e995",
    pick: [
      { exact: "usr/lib/R/lib/libR.so", dest: "lib/libR.so", mode: 0o755 },
      { subtree: "usr/lib/R", exclude: ["modules/R_de.so", "library/tcltk/**", "library/translations/**"] },
      { subtree: "usr/share/R/share", exclude: ["texmf/**"] },
      { exact: "usr/share/doc/r-base-core/copyright", dest: "LICENSES/r-base-core_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-boot_1.3-31-1~bullseyecran.0_all.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-boot_1.3-31-1~bullseyecran.0_all.deb"),
    bytes: 642924,
    sha256: "ef1cb80089935027c8f4e668e52160b32e6b5d600bc77d9bbc36b85705e032b1",
    pick: [
      { subtree: "usr/lib/R/library/boot", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-boot/copyright", dest: "LICENSES/r-cran-boot_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-class_7.3-23-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-class_7.3-23-1~bullseyecran.0_arm64.deb"),
    bytes: 90092,
    sha256: "274279bbb6b5bbea6f6a649b059cfa904b66a36de496ff8dbd0810b08a1e4cbc",
    pick: [
      { subtree: "usr/lib/R/library/class", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-class/copyright", dest: "LICENSES/r-cran-class_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-cluster_2.1.8.1-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-cluster_2.1.8.1-1~bullseyecran.0_arm64.deb"),
    bytes: 583700,
    sha256: "09a34f529015f71165f2465a04a0339187b32a33ca6201ed7464c6f49fd7b3dd",
    pick: [
      { subtree: "usr/lib/R/library/cluster", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-cluster/copyright", dest: "LICENSES/r-cran-cluster_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-codetools_0.2-20-1~bullseyecran.1_all.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-codetools_0.2-20-1~bullseyecran.1_all.deb"),
    bytes: 94120,
    sha256: "346df136a51e5bec4b65496a9c02aa5f2da59607f859eda868ef9c5a8bac6f04",
    pick: [
      { subtree: "usr/lib/R/library/codetools", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-codetools/copyright", dest: "LICENSES/r-cran-codetools_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-foreign_0.8.90-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-foreign_0.8.90-1~bullseyecran.0_arm64.deb"),
    bytes: 251604,
    sha256: "65055fea583002639063e0106681bb8fc234605ab3565ddadf42a4c06b99df7b",
    pick: [
      { subtree: "usr/lib/R/library/foreign", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-foreign/copyright", dest: "LICENSES/r-cran-foreign_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-kernsmooth_2.23-26-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-kernsmooth_2.23-26-1~bullseyecran.0_arm64.deb"),
    bytes: 93552,
    sha256: "c0943e6ef4e366b33db8552532fa8be97727652ce128f3192f431db024ff7e37",
    pick: [
      { subtree: "usr/lib/R/library/KernSmooth", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-kernsmooth/copyright", dest: "LICENSES/r-cran-kernsmooth_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-lattice_0.22-7-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-lattice_0.22-7-1~bullseyecran.0_arm64.deb"),
    bytes: 1427068,
    sha256: "c042539be99b95512b346e8458b5d2f6e913c94a8e458e2862fce7711962667e",
    pick: [
      { subtree: "usr/lib/R/library/lattice", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-lattice/copyright", dest: "LICENSES/r-cran-lattice_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-mass_7.3-65-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-mass_7.3-65-1~bullseyecran.0_arm64.deb"),
    bytes: 1121280,
    sha256: "87b4efd19816af716757500ce7d324011496afb7242ddd0c952aa8982ebf2b65",
    pick: [
      { subtree: "usr/lib/R/library/MASS", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-mass/copyright", dest: "LICENSES/r-cran-mass_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-matrix_1.7-3-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-matrix_1.7-3-1~bullseyecran.0_arm64.deb"),
    bytes: 4027068,
    sha256: "70d3c0d3d2532f63db9cf7707575e59bd37cdbef1d14f56c45e36d7b9dbcdef6",
    pick: [
      { subtree: "usr/lib/R/library/Matrix", exclude: ["po/**", "include/**"] },
      { exact: "usr/share/doc/r-cran-matrix/copyright", dest: "LICENSES/r-cran-matrix_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-mgcv_1.9-3-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-mgcv_1.9-3-1~bullseyecran.0_arm64.deb"),
    bytes: 3368936,
    sha256: "870d1184c3ff2e72b8b30692615ec01a28232219f0b8e4c5e5d3b992a738214c",
    pick: [
      { subtree: "usr/lib/R/library/mgcv", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-mgcv/copyright", dest: "LICENSES/r-cran-mgcv_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-nlme_3.1.168-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-nlme_3.1.168-1~bullseyecran.0_arm64.deb"),
    bytes: 2331988,
    sha256: "6550206a01fb0a38e3e9819114daca826c007e4d8b67230bf712f538f5b091bb",
    pick: [
      { subtree: "usr/lib/R/library/nlme", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-nlme/copyright", dest: "LICENSES/r-cran-nlme_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-nnet_7.3-20-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-nnet_7.3-20-1~bullseyecran.0_arm64.deb"),
    bytes: 112008,
    sha256: "8137f8c9d820cbd7d3de814ba768d094c7983010e847f8d8733806b521a354a3",
    pick: [
      { subtree: "usr/lib/R/library/nnet", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-nnet/copyright", dest: "LICENSES/r-cran-nnet_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-rpart_4.1.24-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-rpart_4.1.24-1~bullseyecran.0_arm64.deb"),
    bytes: 689328,
    sha256: "2b976622bc2c7090b61e0a38863d46883e3f8ea789717d0c5a07b18ba9bfd131",
    pick: [
      { subtree: "usr/lib/R/library/rpart", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-rpart/copyright", dest: "LICENSES/r-cran-rpart_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-spatial_7.3-18-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-spatial_7.3-18-1~bullseyecran.0_arm64.deb"),
    bytes: 130120,
    sha256: "a8a5be5ca8dc7a3ed7f4a8ff7ee9ff41bbb3d47e735a5bce950f10994d57568e",
    pick: [
      { subtree: "usr/lib/R/library/spatial", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-spatial/copyright", dest: "LICENSES/r-cran-spatial_copyright", mode: 0o644 },
    ],
  },
  {
    file: "bullseye-cran40/r-cran-survival_3.8-3-1~bullseyecran.0_arm64.deb",
    urls: rPackageUrls("cran", "bullseye-cran40/r-cran-survival_3.8-3-1~bullseyecran.0_arm64.deb"),
    bytes: 8257460,
    sha256: "b4ad9b533b1f18748a0e9b1d1c12bf8bec13afa81391b47d1fa8600bc89585aa",
    pick: [
      { subtree: "usr/lib/R/library/survival", exclude: ["po/**"] },
      { exact: "usr/share/doc/r-cran-survival/copyright", dest: "LICENSES/r-cran-survival_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/l/lapack/libblas3_3.9.0-3+deb11u1_arm64.deb"),
    bytes: 100480,
    sha256: "110e3097a39569b752938bf0900f872be46673ccce75ae9af7a348c495fa5cfa",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/blas/libblas.so.3.9.0", dest: "lib/libblas.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libblas3/copyright", dest: "LICENSES/libblas3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/u/util-linux/libblkid1_2.36.1-8+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/u/util-linux/libblkid1_2.36.1-8+deb11u2_arm64.deb"),
    bytes: 187248,
    sha256: "3fbb4e3ffd78dcc7e181d424beb934233d5717a15998ad2e18d241b14ddf2e10",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libblkid.so.1.1.0", dest: "lib/libblkid.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libblkid1/copyright", dest: "LICENSES/libblkid1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/b/brotli/libbrotli1_1.0.9-2+b2_arm64.deb"),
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
    urls: rPackageUrls("main", "pool/main/libb/libbsd/libbsd0_0.11.3-1+deb11u1_arm64.deb"),
    bytes: 106012,
    sha256: "614d36d41b670955a75526865bd321703f2accb6e0c07ee4c283fbba12e494df",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libbsd.so.0.11.3", dest: "lib/libbsd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libbsd0/copyright", dest: "LICENSES/libbsd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/c/cairo/libcairo2_1.16.0-5_arm64.deb",
    urls: rPackageUrls("main", "pool/main/c/cairo/libcairo2_1.16.0-5_arm64.deb"),
    bytes: 647736,
    sha256: "5b18336974b045dda5fbd64799f06247f6b216ee54f3391adc90f0bf81596de5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcairo.so.2.11600.0", dest: "lib/libcairo.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcairo2/copyright", dest: "LICENSES/libcairo2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/e/e2fsprogs/libcom-err2_1.46.2-2+deb11u1_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/e/e2fsprogs/libcom-err2_1.46.2-2+deb11u1_arm64.deb"),
    bytes: 74148,
    sha256: "e2e8d7bd8b4edcc20f4fcee0db1ab50d81c7879e17b58a62fe96974d414a6e11",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libcom_err.so.2.1", dest: "lib/libcom_err.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libcom-err2/copyright", dest: "LICENSES/libcom-err2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/c/curl/libcurl4_7.74.0-1.3+deb11u16_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/c/curl/libcurl4_7.74.0-1.3+deb11u16_arm64.deb"),
    bytes: 326616,
    sha256: "1c621b8c4787c4c155c198552b4d8d47ec6e3a4cb87a371fffef790f870a476b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcurl.so.4.7.0", dest: "lib/libcurl.so.4", mode: 0o755 },
      { exact: "usr/share/doc/libcurl4/copyright", dest: "LICENSES/libcurl4_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libd/libdatrie/libdatrie1_0.2.13-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libd/libdatrie/libdatrie1_0.2.13-1_arm64.deb"),
    bytes: 42100,
    sha256: "e2953eec7abf0addebb53d6690a5b52b0e8429492328636e495ce016d819c4c7",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdatrie.so.1.4.0", dest: "lib/libdatrie.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libdatrie1/copyright", dest: "LICENSES/libdatrie1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libd/libdeflate/libdeflate0_1.7-1_arm64.deb"),
    bytes: 47684,
    sha256: "a1adc22600ea5e44e8ea715972ac2af7994cc7ff4d94bba8e8b01abb9ddbdfd0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libdeflate.so.0", dest: "lib/libdeflate.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libdeflate0/copyright", dest: "LICENSES/libdeflate0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libf/libffi/libffi7_3.3-6_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libf/libffi/libffi7_3.3-6_arm64.deb"),
    bytes: 20648,
    sha256: "eb748e33ae4ed46f5a4c14b7a2a09792569f2029ede319d0979c373829ba1532",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libffi.so.7.1.0", dest: "lib/libffi.so.7", mode: 0o755 },
      { exact: "usr/share/doc/libffi7/copyright", dest: "LICENSES/libffi7_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2_arm64.deb"),
    bytes: 343668,
    sha256: "18b13ef8a46e9d79ba6a6ba2db0c86e42583277b5d47f6942f3223e349c22641",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfontconfig.so.1.12.0", dest: "lib/libfontconfig.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libfontconfig1/copyright", dest: "LICENSES/libfontconfig1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/f/freetype/libfreetype6_2.10.4+dfsg-1+deb11u2_arm64.deb"),
    bytes: 393276,
    sha256: "0e8e39f26802a8e7695c058ac4fe704fbcc0b4e2c911bfdf2b53c31939e8c029",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfreetype.so.6.17.4", dest: "lib/libfreetype.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libfreetype6/copyright", dest: "LICENSES/libfreetype6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fribidi/libfribidi0_1.0.8-2+deb11u1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/f/fribidi/libfribidi0_1.0.8-2+deb11u1_arm64.deb"),
    bytes: 64916,
    sha256: "3312d582ecb8b396ec09a10dfed4d06e9b74952dedf94a13f71c8a93a5f4661e",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfribidi.so.0.4.0", dest: "lib/libfribidi.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libfribidi0/copyright", dest: "LICENSES/libfribidi0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libg/libgcrypt20/libgcrypt20_1.8.7-6_arm64.deb"),
    bytes: 493972,
    sha256: "61ec779149f20923b30adad7bdf4732957e88a5b6a26d94b2210dfe79409959b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgcrypt.so.20.2.8", dest: "lib/libgcrypt.so.20", mode: 0o755 },
      { exact: "usr/share/doc/libgcrypt20/copyright", dest: "LICENSES/libgcrypt20_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb",
    urls: rPackageUrls("main", "pool/main/g/gcc-10/libgfortran5_10.2.1-6_arm64.deb"),
    bytes: 333028,
    sha256: "967866fc2caf00fd28a3a515234131d7301043288b4a36e46b7dc16050a6f862",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgfortran.so.5.0.0", dest: "lib/libgfortran.so.5", mode: 0o755 },
    ],
  },
  {
    file: "pool/updates/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/g/glib2.0/libglib2.0-0_2.66.8-1+deb11u8_arm64.deb"),
    bytes: 1290200,
    sha256: "ab5094e1692417fbf9543c834d0b18a5cde9fe7a0f68f480279bda809a5c134c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgio-2.0.so.0.6600.8", dest: "lib/libgio-2.0.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libglib-2.0.so.0.6600.8", dest: "lib/libglib-2.0.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libgmodule-2.0.so.0.6600.8", dest: "lib/libgmodule-2.0.so.0", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libgobject-2.0.so.0.6600.8", dest: "lib/libgobject-2.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libglib2.0-0/copyright", dest: "LICENSES/libglib2.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/g/gmp/libgmp10_6.2.1+dfsg-1+deb11u1_arm64.deb"),
    bytes: 541192,
    sha256: "d52619b6ff8829aa5424dfe3189dd05f22118211e69273e9576030584ffcce80",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgmp.so.10.4.1", dest: "lib/libgmp.so.10", mode: 0o755 },
      { exact: "usr/share/doc/libgmp10/copyright", dest: "LICENSES/libgmp10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u10_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/g/gnutls28/libgnutls30_3.7.1-5+deb11u10_arm64.deb"),
    bytes: 1267852,
    sha256: "a5d731be1bb0b6de3f1a10bfbe10b9a32826972041bc4d8c61caab1d6bb5c08a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgnutls.so.30.29.1", dest: "lib/libgnutls.so.30", mode: 0o755 },
      { exact: "usr/share/doc/libgnutls30/copyright", dest: "LICENSES/libgnutls30_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb",
    urls: rPackageUrls("main", "pool/main/g/gcc-10/libgomp1_10.2.1-6_arm64.deb"),
    bytes: 91556,
    sha256: "813af2e0b8ba0a7cea18c988cd843412ef6d0415700fc860d62816750e741670",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgomp.so.1.0.0", dest: "lib/libgomp.so.1", mode: 0o755 },
    ],
  },
  {
    file: "pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libg/libgpg-error/libgpg-error0_1.38-2_arm64.deb"),
    bytes: 74576,
    sha256: "d1116f4281d6db35279799a21051e0d0e2600d110d7ee2b95b3cca6bec28067c",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libgpg-error.so.0.29.0", dest: "lib/libgpg-error.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libgpg-error0/copyright", dest: "LICENSES/libgpg-error0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/g/graphite2/libgraphite2-3_1.3.14-1_arm64.deb"),
    bytes: 75560,
    sha256: "473362a74ba74ae630fc43675460fb5a1058564a635a301875e00f1c6f9b27cb",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgraphite2.so.3.2.1", dest: "lib/libgraphite2.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libgraphite2-3/copyright", dest: "LICENSES/libgraphite2-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/k/krb5/libgssapi-krb5-2_1.18.3-6+deb11u8_arm64.deb"),
    bytes: 156564,
    sha256: "06579dd253a284c87f60cc421d531efeaab54341abab6f3abdacc96796dcdfe6",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libgssapi_krb5.so.2.2", dest: "lib/libgssapi_krb5.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libgssapi-krb5-2/copyright", dest: "LICENSES/libgssapi-krb5-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1_arm64.deb"),
    bytes: 1444764,
    sha256: "d9f0345391cc661503d1508ccd318b3db48add354e706cf9d66fa16bf99e2d03",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libharfbuzz.so.0.20704.0", dest: "lib/libharfbuzz.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libharfbuzz0b/copyright", dest: "LICENSES/libharfbuzz0b_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/n/nettle/libhogweed6_3.7.3-1_arm64.deb"),
    bytes: 316160,
    sha256: "3e9eea5e474dd98a7de9e4c1ecfbfd6f6efb1d40bf51d6473de9713cf41d2191",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libhogweed.so.6.4", dest: "lib/libhogweed.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libhogweed6/copyright", dest: "LICENSES/libhogweed6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/i/icu/libicu67_67.1-7+deb11u1_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/i/icu/libicu67_67.1-7+deb11u1_arm64.deb"),
    bytes: 8466388,
    sha256: "dc6962480cb81fbf46b69397a10b778151027c917a1e0d40f2c8ed9ec881f8d0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libicudata.so.67.1", dest: "lib/libicudata.so.67", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicui18n.so.67.1", dest: "lib/libicui18n.so.67", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicuuc.so.67.1", dest: "lib/libicuuc.so.67", mode: 0o755 },
      { exact: "usr/share/doc/libicu67/copyright", dest: "LICENSES/libicu67_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libi/libidn2/libidn2-0_2.3.0-5_arm64.deb"),
    bytes: 85288,
    sha256: "0d2e6d39bf65f16861f284be567c1a6c5d4dc6b54dcfdf9dba631546ff4e6796",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libidn2.so.0.3.7", dest: "lib/libidn2.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libidn2-0/copyright", dest: "LICENSES/libidn2-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/j/jbigkit/libjbig0_2.1-3.1+b2_arm64.deb"),
    bytes: 27756,
    sha256: "b71b3e62e162f64cb24466bf7c6e40b05ce2a67ca7fed26d267d498f2896d549",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjbig.so.0", dest: "lib/libjbig.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libjbig0/copyright", dest: "LICENSES/libjbig0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libj/libjpeg-turbo/libjpeg62-turbo_2.0.6-4_arm64.deb"),
    bytes: 133464,
    sha256: "8903394de23dc6ead5abfc80972c8fd44300c9903ad4589d0df926e71977d881",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libjpeg.so.62.3.0", dest: "lib/libjpeg.so.62", mode: 0o755 },
      { exact: "usr/share/doc/libjpeg62-turbo/copyright", dest: "LICENSES/libjpeg62-turbo_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libk5crypto3_1.18.3-6+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/k/krb5/libk5crypto3_1.18.3-6+deb11u8_arm64.deb"),
    bytes: 115364,
    sha256: "366d6fb7b17507d56818f2c41774d13df3831deee86b927eec417cfc250da8b5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libk5crypto.so.3.1", dest: "lib/libk5crypto.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libk5crypto3/copyright", dest: "LICENSES/libk5crypto3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/k/keyutils/libkeyutils1_1.6.1-2_arm64.deb"),
    bytes: 15364,
    sha256: "7101c2380ab47a3627a6fa076a149ab71078263064f936fccbd43efbaed4a2da",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libkeyutils.so.1.9", dest: "lib/libkeyutils.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libkeyutils1/copyright", dest: "LICENSES/libkeyutils1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libkrb5-3_1.18.3-6+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/k/krb5/libkrb5-3_1.18.3-6+deb11u8_arm64.deb"),
    bytes: 346784,
    sha256: "22cf8b164f4c6b68ff827e61feaa2cb514835b0d4393998de68a589c448cbe50",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5.so.3.3", dest: "lib/libkrb5.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5-3/copyright", dest: "LICENSES/libkrb5-3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/k/krb5/libkrb5support0_1.18.3-6+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/k/krb5/libkrb5support0_1.18.3-6+deb11u8_arm64.deb"),
    bytes: 66004,
    sha256: "ab24fb0fa34f5fa17b5122a3469de10f967432fb32b9e6541f97990de1640643",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libkrb5support.so.0.1", dest: "lib/libkrb5support.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libkrb5support0/copyright", dest: "LICENSES/libkrb5support0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/l/lapack/liblapack3_3.9.0-3+deb11u1_arm64.deb"),
    bytes: 1538072,
    sha256: "71d9bfa4715d9a56575d1ea7a2530a4d0d9982ccdc7fc3a788eb88bb921f9918",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/lapack/liblapack.so.3.9.0", dest: "lib/liblapack.so.3", mode: 0o755 },
      { exact: "usr/share/doc/liblapack3/copyright", dest: "LICENSES/liblapack3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/o/openldap/libldap-2.4-2_2.4.57+dfsg-3+deb11u1_arm64.deb"),
    bytes: 221596,
    sha256: "4803bddc9ff915cd91d0cc4ec22c6ab5e07b213e6a44118025fdab8bfa6d20ba",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/liblber-2.4.so.2.11.5", dest: "lib/liblber-2.4.so.2", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libldap_r-2.4.so.2.11.5", dest: "lib/libldap_r-2.4.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libldap-2.4-2/copyright", dest: "LICENSES/libldap-2.4-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libm/libmd/libmd0_1.0.3-3_arm64.deb"),
    bytes: 27868,
    sha256: "3c490cdcce9d25e702e6587b6166cd8e7303fce8343642d9d5d99695282a9e5c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libmd.so.0.0.4", dest: "lib/libmd.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libmd0/copyright", dest: "LICENSES/libmd0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/u/util-linux/libmount1_2.36.1-8+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/u/util-linux/libmount1_2.36.1-8+deb11u2_arm64.deb"),
    bytes: 202716,
    sha256: "1ff25c96e811f2dd31c6217bfe646476b6290e4a7e575af03d3053b038dd8e66",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libmount.so.1.1.0", dest: "lib/libmount.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libmount1/copyright", dest: "LICENSES/libmount1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/n/nettle/libnettle8_3.7.3-1_arm64.deb"),
    bytes: 277252,
    sha256: "5061c931f95dc7277d95fc58bce7c17b1a95c6aa9a9aac781784f3b3dc909047",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnettle.so.8.4", dest: "lib/libnettle.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libnettle8/copyright", dest: "LICENSES/libnettle8_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u3_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/n/nghttp2/libnghttp2-14_1.43.0-1+deb11u3_arm64.deb"),
    bytes: 74364,
    sha256: "cc931465b8e5afd330f67336a579f28d9dc72e1d065140146652279d9bded4a5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libnghttp2.so.14.20.1", dest: "lib/libnghttp2.so.14", mode: 0o755 },
      { exact: "usr/share/doc/libnghttp2-14/copyright", dest: "LICENSES/libnghttp2-14_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/p/p11-kit/libp11-kit0_0.23.22-1_arm64.deb"),
    bytes: 327844,
    sha256: "ac6e8eda3277708069bc6f03aff06dc319855d64ede9fca219938e52f92ee09c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libp11-kit.so.0.3.0", dest: "lib/libp11-kit.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libp11-kit0/copyright", dest: "LICENSES/libp11-kit0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pango1.0/libpango-1.0-0_1.46.2-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/p/pango1.0/libpango-1.0-0_1.46.2-3_arm64.deb"),
    bytes: 183236,
    sha256: "6bbb5d942bf5075e07ba2290687cf03939e29dd89c67cba4d868a5d5ca94d360",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpango-1.0.so.0.4600.2", dest: "lib/libpango-1.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpango-1.0-0/copyright", dest: "LICENSES/libpango-1.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pango1.0/libpangocairo-1.0-0_1.46.2-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/p/pango1.0/libpangocairo-1.0-0_1.46.2-3_arm64.deb"),
    bytes: 48588,
    sha256: "6947061235f6a3fce541b985ae38509298f7b46299e31fd985d7c596e31e4bbf",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpangocairo-1.0.so.0.4600.2", dest: "lib/libpangocairo-1.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpangocairo-1.0-0/copyright", dest: "LICENSES/libpangocairo-1.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pango1.0/libpangoft2-1.0-0_1.46.2-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/p/pango1.0/libpangoft2-1.0-0_1.46.2-3_arm64.deb"),
    bytes: 59404,
    sha256: "75c9b7f28b80822b6e4edea5e2235257f877ac6cade7930c6683e24395e952ec",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpangoft2-1.0.so.0.4600.2", dest: "lib/libpangoft2-1.0.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpangoft2-1.0-0/copyright", dest: "LICENSES/libpangoft2-1.0-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pcre2/libpcre2-8-0_10.36-2+deb11u1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/p/pcre2/libpcre2-8-0_10.36-2+deb11u1_arm64.deb"),
    bytes: 216184,
    sha256: "27a4362a4793cb67a8ae571bd8c3f7e8654dc2e56d99088391b87af1793cca9c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpcre2-8.so.0.10.1", dest: "lib/libpcre2-8.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpcre2-8-0/copyright", dest: "LICENSES/libpcre2-8-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb",
    urls: rPackageUrls("main", "pool/main/p/pcre3/libpcre3_8.39-13_arm64.deb"),
    bytes: 318400,
    sha256: "21cac4064a41dbc354295c437f37bf623f9004513a97a6fa030248566aa986e9",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libpcre.so.3.13.3", dest: "lib/libpcre.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libpcre3/copyright", dest: "LICENSES/libpcre3_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/p/pixman/libpixman-1-0_0.40.0-1.1~deb11u1_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/p/pixman/libpixman-1-0_0.40.0-1.1~deb11u1_arm64.deb"),
    bytes: 444672,
    sha256: "f891c7a1015e3c234d6dc1219caa1fecb9fc2abffd3072d93a5fbf1a4b0a1756",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpixman-1.so.0.40.0", dest: "lib/libpixman-1.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libpixman-1-0/copyright", dest: "LICENSES/libpixman-1-0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libp/libpng1.6/libpng16-16_1.6.37-3+deb11u4_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/libp/libpng1.6/libpng16-16_1.6.37-3+deb11u4_arm64.deb"),
    bytes: 289812,
    sha256: "c2d7462269c4ffcb97253ad9ab503b90a9614c187a9807a4d47b7d62a366ff0f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpng16.so.16.37.0", dest: "lib/libpng16.so.16", mode: 0o755 },
      { exact: "usr/share/doc/libpng16-16/copyright", dest: "LICENSES/libpng16-16_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libp/libpsl/libpsl5_0.21.0-1.2_arm64.deb"),
    bytes: 57080,
    sha256: "12637647316e770c37a4bfec7aef27ed472f2850b5f59dd508505dda32519584",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libpsl.so.5.3.2", dest: "lib/libpsl.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libpsl5/copyright", dest: "LICENSES/libpsl5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/r/readline/libreadline8_8.1-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/r/readline/libreadline8_8.1-1_arm64.deb"),
    bytes: 160276,
    sha256: "500c3cdc00dcaea2c4ed736e00bfcb6cb43c3415e808566c5dfa266dbfc0c5e5",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libreadline.so.8.1", dest: "lib/libreadline.so.8", mode: 0o755 },
      { exact: "usr/share/doc/libreadline8/copyright", dest: "LICENSES/libreadline8_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/r/rtmpdump/librtmp1_2.4+20151223.gitfa8646d.1-2+b2_arm64.deb"),
    bytes: 59364,
    sha256: "a3a1a6e4b02bcd3254e932b1972ed744082fd7dd5cc1545eec3dd3d539ce6c93",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/librtmp.so.1", dest: "lib/librtmp.so.1", mode: 0o755 },
      { exact: "usr/share/doc/librtmp1/copyright", dest: "LICENSES/librtmp1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/c/cyrus-sasl2/libsasl2-2_2.1.27+dfsg-2.1+deb11u1_arm64.deb"),
    bytes: 105104,
    sha256: "fc4c943224b8fb6aaa86439ff60dcec4ca1aeb4730f121e594c68a37b3e0c88f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libsasl2.so.2.0.25", dest: "lib/libsasl2.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libsasl2-2/copyright", dest: "LICENSES/libsasl2-2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libselinux/libselinux1_3.1-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libs/libselinux/libselinux1_3.1-3_arm64.deb"),
    bytes: 84236,
    sha256: "da98279a47dabaa46a83514142f5c691c6a71fa7e582661a3a3db6887ad3e9d1",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libselinux.so.1", dest: "lib/libselinux.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libselinux1/copyright", dest: "LICENSES/libselinux1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libs/libssh2/libssh2-1_1.9.0-2+deb11u1_arm64.deb"),
    bytes: 150468,
    sha256: "35d5bc7a9c7b7b9eabca475598142cd2dad24118e78822670b928ab07d2a3ba4",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssh2.so.1.0.1", dest: "lib/libssh2.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libssh2-1/copyright", dest: "LICENSES/libssh2-1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/o/openssl/libssl1.1_1.1.1w-0+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/o/openssl/libssl1.1_1.1.1w-0+deb11u8_arm64.deb"),
    bytes: 1396228,
    sha256: "0fba4e602e499c97c4b623bd56295115667c312ff583221a71b476dd6983a5e0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcrypto.so.1.1", dest: "lib/libcrypto.so.1.1", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libssl.so.1.1", dest: "lib/libssl.so.1.1", mode: 0o755 },
      { exact: "usr/share/doc/libssl1.1/copyright", dest: "LICENSES/libssl1.1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/libt/libtasn1-6/libtasn1-6_4.16.0-2+deb11u2_arm64.deb"),
    bytes: 53604,
    sha256: "ab522eb1456a3686a1b66477a47bba08d95d9b544bcfa4ab64d54158dff05132",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtasn1.so.6.6.0", dest: "lib/libtasn1.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtasn1-6/copyright", dest: "LICENSES/libtasn1-6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libt/libthai/libthai0_0.1.28-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libt/libthai/libthai0_0.1.28-3_arm64.deb"),
    bytes: 53016,
    sha256: "e7ac0d861936385cca0ea7e3b9b04d20e85a7dfbfaa801e093d9f7fcbcf841f6",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libthai.so.0.3.1", dest: "lib/libthai.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libthai0/copyright", dest: "LICENSES/libthai0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/t/tiff/libtiff5_4.2.0-1+deb11u8_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/t/tiff/libtiff5_4.2.0-1+deb11u8_arm64.deb"),
    bytes: 278640,
    sha256: "5bbf4670b8a7285abe014afe94ff2ea2e73ea4447f0cc050721f6237c549b7ee",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libtiff.so.5.6.0", dest: "lib/libtiff.so.5", mode: 0o755 },
      { exact: "usr/share/doc/libtiff5/copyright", dest: "LICENSES/libtiff5_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb",
    urls: rPackageUrls("main", "pool/main/n/ncurses/libtinfo6_6.2+20201114-2+deb11u2_arm64.deb"),
    bytes: 336124,
    sha256: "58027c991756930a2abb2f87a829393d3fdbfb76f4eca9795ef38ea2b0510e27",
    pick: [
      { exact: "lib/aarch64-linux-gnu/libtinfo.so.6.2", dest: "lib/libtinfo.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libtinfo6/copyright", dest: "LICENSES/libtinfo6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libu/libunistring/libunistring2_0.9.10-4_arm64.deb"),
    bytes: 372448,
    sha256: "53ff395ea4d8cf17c52155a452a0dc15af0ee2fa5cb3b0085b9c7335de8d5f7f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libunistring.so.2.1.0", dest: "lib/libunistring.so.2", mode: 0o755 },
      { exact: "usr/share/doc/libunistring2/copyright", dest: "LICENSES/libunistring2_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/u/util-linux/libuuid1_2.36.1-8+deb11u2_arm64.deb"),
    bytes: 83444,
    sha256: "2b3df73a725c3fe4ec8565ec04124e556122370fc63fd7886f7dfa25092df0ba",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libuuid.so.1.3.0", dest: "lib/libuuid.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libuuid1/copyright", dest: "LICENSES/libuuid1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/libw/libwebp/libwebp6_0.6.1-2.1+deb11u2_arm64.deb"),
    bytes: 243732,
    sha256: "edeb260e528fecae77457a63a468e55837a98079fdd7f1e20e9813c358f8c755",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libwebp.so.6.0.2", dest: "lib/libwebp.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libwebp6/copyright", dest: "LICENSES/libwebp6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/updates/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb",
    urls: rPackageUrls("security", "pool/updates/main/libx/libx11/libx11-6_1.7.2-1+deb11u2_arm64.deb"),
    bytes: 743576,
    sha256: "1ddb1a4d3dbdaeac8fd8d0009a27e6453b15d97362fdd1d3efb1d5f577364f30",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libX11.so.6.4.0", dest: "lib/libX11.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libx11-6/copyright", dest: "LICENSES/libx11-6_copyright", mode: 0o644 },
    ],
  },
  // X11 的另外三个库（1.7.0 真机上加的）：R 的图形模块 modules/R_X11.so 直接需要 libXt（它再要 libSM / libICE）。少了它们，
  // 每次画图 stderr 里都会多一条「grSoftVersion(): unable to load shared object … R_X11.so」的警告（模块本身也留着，见 r-base-core 的 pick）。
  // 手机上没有显示服务器，x11() 照样开不了窗口——带上它们只是为了不让那行警告每次都出现。
  {
    file: "pool/main/libx/libxt/libxt6_1.2.0-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxt/libxt6_1.2.0-1_arm64.deb"),
    bytes: 175528,
    sha256: "63302543152076939104aa610930596fa2496551bfcf0b29547baa055d3dc26d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXt.so.6.0.0", dest: "lib/libXt.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxt6/copyright", dest: "LICENSES/libxt6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libs/libsm/libsm6_1.2.3-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libs/libsm/libsm6_1.2.3-1_arm64.deb"),
    bytes: 33956,
    sha256: "4871361a83b7952eed12e9516e5b5475c8ffc1e6e2d12842373c82f291e82178",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libSM.so.6.0.1", dest: "lib/libSM.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libsm6/copyright", dest: "LICENSES/libsm6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libi/libice/libice6_1.0.10-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libi/libice/libice6_1.0.10-1_arm64.deb"),
    bytes: 55552,
    sha256: "1067dcf02c2fcc4e227a911a4b8916f8295a0ac2bcd20ef3e84e550a97733d60",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libICE.so.6.3.0", dest: "lib/libICE.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libice6/copyright", dest: "LICENSES/libice6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxau/libxau6_1.0.9-1_arm64.deb"),
    bytes: 19696,
    sha256: "36c2bf400641a80521093771dc2562c903df4065f9eb03add50d90564337ea6c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXau.so.6.0.0", dest: "lib/libXau.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxau6/copyright", dest: "LICENSES/libxau6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb-render0_1.14-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxcb/libxcb-render0_1.14-3_arm64.deb"),
    bytes: 110768,
    sha256: "e794ba2657c5f21dcca327343b41b1997a150b6ac27977970404d60f471be48a",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb-render.so.0.0.0", dest: "lib/libxcb-render.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libxcb-render0/copyright", dest: "LICENSES/libxcb-render0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb-shm0_1.14-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxcb/libxcb-shm0_1.14-3_arm64.deb"),
    bytes: 101496,
    sha256: "e7f59fc41744fe6b8b9ba97b262a051621173689e2a3e5ebb26dc253c9bdc48b",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb-shm.so.0.0.0", dest: "lib/libxcb-shm.so.0", mode: 0o755 },
      { exact: "usr/share/doc/libxcb-shm0/copyright", dest: "LICENSES/libxcb-shm0_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxcb/libxcb1_1.14-3_arm64.deb"),
    bytes: 138164,
    sha256: "48f82b65c93adb7af7757961fdd2730928316459f008d767b7104a56bc20a8f1",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libxcb.so.1.1.0", dest: "lib/libxcb.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libxcb1/copyright", dest: "LICENSES/libxcb1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxdmcp/libxdmcp6_1.1.2-3_arm64.deb"),
    bytes: 25358,
    sha256: "e92569ac33247261aa09adfadc34ced3994ac301cf8b58de415a2d5dbf15ccfc",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXdmcp.so.6.0.0", dest: "lib/libXdmcp.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxdmcp6/copyright", dest: "LICENSES/libxdmcp6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxext/libxext6_1.3.3-1.1_arm64.deb"),
    bytes: 51620,
    sha256: "57237ecf54662372e206b154c0ab6096e05955e048552575b45d3ad14a6ff6e5",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXext.so.6.4.0", dest: "lib/libXext.so.6", mode: 0o755 },
      { exact: "usr/share/doc/libxext6/copyright", dest: "LICENSES/libxext6_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libx/libxrender/libxrender1_0.9.10-1_arm64.deb",
    urls: rPackageUrls("main", "pool/main/libx/libxrender/libxrender1_0.9.10-1_arm64.deb"),
    bytes: 30440,
    sha256: "fcae69900b599e7b31b31eafa203a184e00376ade1d2f74f9b3d7b24991573a0",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libXrender.so.1.3.0", dest: "lib/libXrender.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libxrender1/copyright", dest: "LICENSES/libxrender1_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb",
    urls: rPackageUrls("main", "pool/main/g/gcc-10/gcc-10-base_10.2.1-6_arm64.deb"),
    bytes: 201340,
    sha256: "7d782bece7b4a36bed045a7e17d17244cb8f7e4732466091b01412ebf215defb",
    pick: [
      { exact: "usr/share/doc/gcc-10-base/copyright", dest: "LICENSES/gcc-10-base_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-2_all.deb",
    urls: rPackageUrls("main", "pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-2_all.deb"),
    bytes: 1068896,
    sha256: "1f67421437b6eb18669d2868e3e02cb88668683d635198142f48aacc5b397118",
    pick: [
      { subtree: "usr/share/fonts/truetype/dejavu" },
      { exact: "usr/share/doc/fonts-dejavu-core/copyright", dest: "LICENSES/fonts-dejavu-core_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-3.1_all.deb",
    urls: rPackageUrls("main", "pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-3.1_all.deb"),
    bytes: 1605712,
    sha256: "239163df984eea5c9da3b551aee374936222cdbd67f1a1be3cdcf3d76143ad66",
    pick: [
      { subtree: "usr/share/fonts/truetype/wqy" },
      { exact: "usr/share/doc/fonts-wqy-microhei/copyright", dest: "LICENSES/fonts-wqy-microhei_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb",
    urls: rPackageUrls("main", "pool/main/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb"),
    bytes: 7478908,
    sha256: "cfed2c29164ff2f133e40ed2046610b172b8618d174840936ac4ec9b6fd668e7",
    pick: [
      { subtree: "usr/share/fonts/truetype/wqy" },
      { exact: "usr/share/doc/fonts-wqy-zenhei/copyright", dest: "LICENSES/fonts-wqy-zenhei_copyright", mode: 0o644 },
    ],
  },
];

// Rust：官方的合并安装包（rustc + rust-std + cargo + rust-docs + rustfmt + clippy 都在里面），只取要用的三个组件；
// 镜像 rsproxy.cn 是同一份字节（真机实测 2.2 MB/s，官方源只有 20 KB/s），下完照样按 sha256 和字节数核对。
const RUST_URL = "https://static.rust-lang.org/dist/2026-11-27/rust-1.100.1-aarch64-unknown-linux-gnu.tar.xz";
const RUST_MIRRORS = ["https://rsproxy.cn/dist/2026-11-27/rust-1.100.1-aarch64-unknown-linux-gnu.tar.xz"];

// 外置 JDK：Temurin（Adoptium）的完整版 OpenJDK 21 LTS。官方 GitHub Releases 保底（实测很慢），清华 TUNA 的
// Adoptium 镜像是同一份字节（2026-12-15 实测 22 秒下完 206 MB，sha256 与官方一致；华为云/中科大/阿里云等都不可用）。
const JDK_URL =
  "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_aarch64_linux_hotspot_21.0.13.1_2.tar.gz";
const JDK_MIRRORS = [
  "https://mirrors.tuna.tsinghua.edu.cn/Adoptium/21/jdk/aarch64/linux/OpenJDK21U-jdk_aarch64_linux_hotspot_21.0.13.1_2.tar.gz",
  "https://mirrors4.tuna.tsinghua.edu.cn/Adoptium/21/jdk/aarch64/linux/OpenJDK21U-jdk_aarch64_linux_hotspot_21.0.13.1_2.tar.gz",
  "https://mirrors6.tuna.tsinghua.edu.cn/Adoptium/21/jdk/aarch64/linux/OpenJDK21U-jdk_aarch64_linux_hotspot_21.0.13.1_2.tar.gz",
];

// 外置 Dart：官方 Dart SDK 3.13.7 的 Linux arm64 包（一个 zip，里面是整棵 dart-sdk/ 目录树）。三个来源是同一份字节
// （2026-12-16 实测三处字节数一致，整包从 CFUG 下下来 sha256 和官方一字不差）：官方归档保底，CFUG 和南大是国内镜像。
// 南大是快照镜像，新版本会滞后几小时到一天——这里钉死了版本，不受影响。
// 版本钉在 3.13.7：Dart 3.14.0 起要 glibc 2.32–2.34 的 33 个符号，App 自带的 glibc 2.31 在加载阶段就失败（真机复现）；
// 3.13.7 及更早只要 2.17 / 2.18。以后升级 SDK 必须重新验「能不能加载」，不能只看版本号。
const DART_URL = "https://storage.googleapis.com/dart-archive/channels/stable/release/3.13.7/sdk/dartsdk-linux-arm64-release.zip";
const DART_MIRRORS = [
  "https://storage.flutter-io.cn/dart-archive/channels/stable/release/3.13.7/sdk/dartsdk-linux-arm64-release.zip",
  "https://mirror.nju.edu.cn/flutter/dart-archive/channels/stable/release/3.13.7/sdk/dartsdk-linux-arm64-release.zip",
];

// 外置 JDK 的工具入口（主入口 jdk 就是 executable，即 bin/java）。bin/javac 这类 launcher 经 glibc 加载器启动时
// 算不出 application home（/proc/self/exe 指向的是加载器），统一走 java -m <模块>/<Main>，映射表和 tools/native/java.c
// 同一套（java.c 里只有六个：javac / jar / keytool / jshell / jmod / jlink；外置 JDK 多了 javap / javadoc 两个）
// （2026-12-15 真机实测全过；jdk.tools.jlink.Main 不带 internal 的那个不存在）。对象写法：program 是相对工具
// 目录的路径，prepend 是拼在用户参数前面的前置参数，label 给 cli_list 展示这个入口是什么工具。
const JDK_PROGRAMS = {
  "jdk-javac": { program: "bin/java", prepend: ["--add-modules", "ALL-DEFAULT", "-m", "jdk.compiler/com.sun.tools.javac.Main"], label: "javac" },
  "jdk-jar": { program: "bin/java", prepend: ["-m", "jdk.jartool/sun.tools.jar.Main"], label: "jar" },
  "jdk-javap": { program: "bin/java", prepend: ["-m", "jdk.jdeps/com.sun.tools.javap.Main"], label: "javap" },
  "jdk-javadoc": { program: "bin/java", prepend: ["-m", "jdk.javadoc/jdk.javadoc.internal.tool.Main"], label: "javadoc" },
  "jdk-jmod": { program: "bin/java", prepend: ["-m", "jdk.jlink/jdk.tools.jmod.Main"], label: "jmod" },
  "jdk-jlink": { program: "bin/java", prepend: ["-m", "jdk.jlink/jdk.tools.jlink.internal.Main"], label: "jlink" },
  "jdk-keytool": { program: "bin/java", prepend: ["-m", "java.base/sun.security.tools.keytool.Main"], label: "keytool" },
  "jdk-jshell": { program: "bin/java", prepend: ["-m", "jdk.jshell/jdk.internal.jshell.tool.JShellToolProvider"], label: "jshell" },
};

// C#（外置）：微软官方 .NET 10 SDK（2026-12-18 从本机核对：235,455,556 字节，sha256 和微软的发布元数据一致）。版本钉死，和 JDK / Dart 一样。
// 用户 2026-12-18 定：下载源只留微软自己的服务器（国内没有这个包的镜像；华为云的地址给的是网页首页，安装器按字节数和 sha256 会拒掉），
// 说明里要写清「只有微软一个源」。
const DOTNET_URL = "https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-linux-arm64.tar.gz";
const DOTNET_MIRRORS = ["https://dotnetcli.blob.core.windows.net/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-linux-arm64.tar.gz"];
const DOTNET_SHA256 = "3b0d8c79e3d1344218bc998a5e6bef2024a6d033826d246911a23d810097af69";
const DOTNET_BYTES = 235455556;
// 主包之外附加的 .deb（安装器的 extraPackages）：.NET 运行时要、而 App 的运行库里没有的两个库，都是 Debian 13 官方包。
// OpenSSL（SHA / AES / 随机数，SDK 一启动就要用）；ICU 是语言包（用户定：必须带——中文格式、文字排序、时区都要对）。
// 每个包四个公开源 + snapshot.debian.org 兜底（按文件的 SHA1 存，旧版本被安全更新顶掉之后还下得到）。
const TRIXIE_BASES = [
  "https://mirrors.huaweicloud.com/debian/",
  "https://mirrors.tuna.tsinghua.edu.cn/debian/",
  "https://mirror.nju.edu.cn/debian/",
  "https://deb.debian.org/debian/",
];
const trixieUrls = (file, sha1) => [
  ...TRIXIE_BASES.map((base) => base + file),
  `https://snapshot.debian.org/file/${sha1}/${file.slice(file.lastIndexOf("/") + 1)}`,
];
const DOTNET_EXTRA_PACKAGES = [
  {
    file: "pool/main/o/openssl/libssl3t64_3.5.9-1~deb13u1_arm64.deb",
    urls: trixieUrls("pool/main/o/openssl/libssl3t64_3.5.9-1~deb13u1_arm64.deb", "a4864524fcbe219fa7f98f99ff3965677c28a3c7"),
    bytes: 2775368,
    sha256: "18edc2b123e8e81efcc14ea5502454b4505285aa9d3325c22315e9304acb25ca",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libssl.so.3", dest: "lib/libssl.so.3", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libcrypto.so.3", dest: "lib/libcrypto.so.3", mode: 0o755 },
      { exact: "usr/share/doc/libssl3t64/copyright", dest: "LICENSES/libssl3t64_copyright", mode: 0o644 },
    ],
  },
  {
    // .NET 按 libicuuc.so.<版本> / libicui18n.so.<版本> / libicudata.so.<版本> 找语言包（支持 60 到「编译时版本 + 30」）。
    file: "pool/main/i/icu/libicu76_76.1-4_arm64.deb",
    urls: trixieUrls("pool/main/i/icu/libicu76_76.1-4_arm64.deb", "8bfd53ff793d1cb46b0fe3905bb123634e1c5830"),
    bytes: 9523672,
    sha256: "62eb15577c881b7d02aa861e3eb860902335630cc8174daf525b48c2fa39298f",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libicudata.so.76.1", dest: "lib/libicudata.so.76", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicui18n.so.76.1", dest: "lib/libicui18n.so.76", mode: 0o755 },
      { exact: "usr/lib/aarch64-linux-gnu/libicuuc.so.76.1", dest: "lib/libicuuc.so.76", mode: 0o755 },
      { exact: "usr/share/doc/libicu76/copyright", dest: "LICENSES/libicu76_copyright", mode: 0o644 },
    ],
  },
];
const DOTNET_EXTRA_BYTES = DOTNET_EXTRA_PACKAGES.reduce((sum, pkg) => sum + pkg.bytes, 0);
// 装好后的字节 = SDK 解出来的普通文件 677,004,619 + 两个附加包取的文件 45,455,173 + 附件 dotnet-support（SOURCES.txt，3,590）。
// pad 上实装核对过（2026-12-18）：4,915 个文件、722,463,382 字节，和这个数一样。tools/test-cli.mjs 钉着「前两项之和 + 附件目录的实际大小」，
// 附件改了这里要跟着改。
const DOTNET_INSTALLED_BYTES = 722463382;

// 1.7.4：统一入口 zc-tool 的 cc 动作要用的字段 cc（可选；不写 = 不支持）：headers 是这个工具给 cc 用的头目录模板
// （只认 {tool}（files/cli/<名字>）和 {engine}（引擎目录）两种占位符），由 engine/guard-rules.cjs 展开后写进规则文件的
// cliPolicy.cc.targets；unavailable 是中文原因（这个工具没带开发包 / 只有 C++ ABI 编不了），有它时 cc 动作直接拒绝。
export const CATALOG = [
  {
    name: "libtv",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "libtv",
    // glibc：官方 Linux 版，走 libzccli 启动器（glibc 2.31 + 垫片 + glibc 版护栏）。
    kind: "glibc",
    version: "1.2.0",
    displayVersion: "1.2.0",
    description: "LibTV 命令行：操作 LibTV 的画布、生成图片 / 视频、下载产物。用法见它自己的 --help。",
    url: LIBTV_URL,
    mirrors: LIBTV_MIRRORS,
    urls: makeUrls(LIBTV_URL, LIBTV_MIRRORS),
    sha256: "d5646d2114c5f0d835edd07d315cb8c832de519f64715a5fa74a26a0ee07a164",
    bytes: 27907178,
    downloadBytes: 27907178,
    installedBytes: 69 * MB,
    archive: "zip-single",
    // 压缩包里的路径。安装时只取这一个文件，别的不要。
    entry: "libtv-linux-arm64/libtv",
    executable: "bin/libtv",
    hasAuth: true,
    skill: "cli-libtv",
    modes: null,
    defaultMode: null,
    memoryMb: 128,
    rssLimitKb: null,
    license: "LibTV 官方条款",
    upstream: "https://www.liblib.art/",
    memoryNote: "",
    cc: { headers: [] },
  },
  {
    name: "python",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "Python（外置）",
    kind: "glibc",
    version: "3.13.18",
    displayVersion: "3.13.18",
    description: "外置 Python 3.13（支持 pip 安装第三方包、运行子进程和内置环境没有的库）。",
    url: PYTHON_URL,
    mirrors: PYTHON_MIRRORS,
    urls: makeUrls(PYTHON_URL, PYTHON_MIRRORS),
    sha256: "6e0b9d535850b27141d953ebeec44a92e6bef5fe4e72987b14527e4942b1e6f9",
    bytes: 27394787,
    downloadBytes: 27394787,
    installedBytes: 75 * MB,
    archive: "tar-gz-tree",
    entry: "python/",
    stripPrefix: "python/",
    executable: "bin/python3.13",
    support: "python-support",
    hasAuth: false,
    skill: "cli-python",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 256,
    rssLimitKb: 1_048_576,
    depsSubdir: "py-ext",
    userBase: true,
    license: "PSF-2.0",
    upstream: "https://github.com/astral-sh/python-build-standalone",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    cc: { headers: ["{tool}/include/python3.13"] },
  },
  {
    name: "ffmpeg",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "ffmpeg（外置）",
    kind: "glibc",
    version: "n9.1-7-gb19b76de55",
    displayVersion: "9.1",
    description: "外置 ffmpeg 9.1：补足内置媒体工具做不到的无损快剪、MP3/GIF/MKV、软字幕轨、4K、不变调变速等能力。",
    url: FFMPEG_URL,
    mirrors: FFMPEG_MIRRORS,
    urls: makeUrls(FFMPEG_URL, FFMPEG_MIRRORS),
    sha256: "4d1269102e02fc809d6564c8c914b955e8210c7cda4a0ae6abaa8601a6388c0f",
    bytes: 54513760,
    downloadBytes: 54513760,
    installedBytes: 130 * MB,
    archive: "tar-xz-pick",
    entry: "bin/ffmpeg",
    pick: [
      { suffix: "/bin/ffmpeg", dest: "bin/ffmpeg", mode: 0o755 },
      { suffix: "/LICENSE.txt", dest: "LICENSE.txt", mode: 0o644 },
    ],
    executable: "bin/ffmpeg",
    hasAuth: false,
    skill: "cli-ffmpeg",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 512,
    rssLimitKb: 1_572_864,
    depsSubdir: "ffmpeg-cache",
    license: "GPL-3.0-or-later",
    upstream: "https://github.com/FFmpeg-Builds/FFmpeg-Builds",
    memoryNote: "建议 12 GB 内存及以上的手机使用，尤其是处理高分辨率视频时。",
    cc: { headers: [] },
  },
  {
    name: "curl",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "curl（外置）",
    kind: "glibc",
    version: "7.74.0",
    displayVersion: "7.74.0",
    description: "外置 curl 7.74.0（Debian 11 官方包）：完整的命令行 HTTP / HTTPS 客户端，能上传、断点续传、带 cookie、看响应头和握手耗时，补足内置 fetch 做不到的。",
    // 不自己托管：设备上直接从 Debian 官方归档和国内镜像站下 27 个 .deb（再加 base-files 取许可全文），逐包校验。
    archive: "deb-pick",
    packages: CURL_PACKAGES.map((pkg) => ({
      file: pkg.file,
      urls: curlPackageUrls(pkg.pool, pkg.file),
      bytes: pkg.bytes,
      sha256: pkg.sha256,
      pick: pkg.pick,
    })),
    // 整组包的指纹（registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）+ 总字节数。
    sha256: "45ffd13452233262b2897bc89abaf52fe04140c257ae7e95f82f355e192eb83d",
    bytes: 7598696,
    downloadBytes: 7598696,
    installedBytes: 15 * MB,
    executable: "bin/curl",
    hasAuth: false,
    skill: "cli-curl",
    modes: null,
    defaultMode: null,
    memoryMb: 64,
    rssLimitKb: null,
    license: "curl 许可（MIT 式）+ 各依赖库许可见包内 LICENSES/",
    upstream: "https://curl.se/",
    // 没装或被停用时，命令行里的 curl 回落到系统自带的那个（系统有才回；cli_run 那条路不回落）。
    systemFallback: "/system/bin/curl",
    memoryNote: "",
    cc: { headers: [] },
  },
  {
    name: "rust",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "Rust（外置）",
    kind: "glibc",
    version: "1.100.1",
    displayVersion: "1.100.1",
    description: "官方 Rust 工具链（rustc / cargo / 标准库）：写、编、跑 Rust 工程；编出来的程序可以在当前工作区里直接运行。",
    url: RUST_URL,
    mirrors: RUST_MIRRORS,
    urls: makeUrls(RUST_URL, RUST_MIRRORS),
    sha256: "480fe52727ce7372f0b2597c24e462bb3f25d1dc534a05c3e003cf7254e69153",
    bytes: 189056720,
    downloadBytes: 189056720,
    installedBytes: 506 * MB,
    archive: "tar-xz-pick",
    // 只取 rustc、rust-std、cargo 三个组件，叠到工具目录根上（官方的 install.sh 也是这么装的：rustc 靠自己的路径找 sysroot）。
    // rust-docs（解压后 1.2 GB）、rustfmt、clippy、rust-analyzer 这些不要。
    pick: [
      { subtree: "rustc", dest: "" },
      { subtree: "rust-std-aarch64-unknown-linux-gnu/lib", dest: "lib" },
      { subtree: "cargo", dest: "" },
    ],
    // 入口是包装程序（工具自带的附件里）：它负责把链接器和依赖目录告诉真正的 cargo / rustc。
    executable: "bin/cargo-shim",
    programs: { rustc: "bin/rustc-shim", cargo: "bin/cargo-shim" },
    support: "rust-support",
    hasAuth: false,
    skill: "cli-rust",
    modes: null,
    defaultMode: null,
    // 启动前要给这个工具预留多少内存：按设备总内存的 18% 算（2026-12-15 用户定的比例口径）。
    // 固定值不合适：2 GB 时这台 7.8 GB 平板会话一忙就被 45% 预算拒（后台常驻 1.2–1.5 GB），1 GB 又没法照搬到别的内存规格。
    // 按比例后「让不让起」的条件是「后台占用 ≤ 总内存的 27%」，所有手机一个口径。真正的硬限是 cli_run 的 3 GB 看门狗（下一行）。
    memoryPercent: 18,
    rssLimitKb: 3_145_728,
    depsSubdir: "rust-cache",
    // 会编译：启动器放行「当前工作区里编出来的 glibc 程序」（cargo run / cargo test / build script）。
    builds: true,
    // 嵌套启动（cargo 起 rustc、rustc 起链接器、cargo 起 build script）时原样传给子进程的环境变量前缀：
    // cargo 给 build script 的 CARGO_* / OUT_DIR / TARGET / HOST / OPT_LEVEL / PROFILE / DEBUG，给 rustc 的 RUSTC / RUSTFLAGS。
    passthrough: ["CARGO", "RUST", "OUT_DIR", "TARGET", "HOST", "OPT_LEVEL", "PROFILE", "DEBUG"],
    license: "MIT OR Apache-2.0",
    upstream: "https://www.rust-lang.org/",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    cc: { headers: [] },
  },
  {
    name: "jdk",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "JDK（外置）",
    kind: "glibc",
    version: "21.0.13.1",
    displayVersion: "21.0.13.1",
    description: "完整版 OpenJDK 21 LTS（Temurin），带 javac / jar / javap / javadoc / jlink / jmod / jshell 等全套工具。",
    url: JDK_URL,
    mirrors: JDK_MIRRORS,
    urls: makeUrls(JDK_URL, JDK_MIRRORS),
    sha256: "8c72816a6b308842d5ed1f13e5826b69c567da4784f7238d7e800efa71fe54b1",
    bytes: 206031041,
    downloadBytes: 206031041,
    installedBytes: 362366641,
    archive: "tar-gz-tree",
    // 官方包里是 jdk-21.0.13.1+2/ 一层目录，去掉前缀直接落在工具目录根上（legal/ 下的相对软链解包器会保留）。
    stripPrefix: "jdk-21.0.13.1+2/",
    executable: "bin/java",
    programs: JDK_PROGRAMS,
    // JVM 工具：cli_run 和 shell 函数都会在用户参数前面补 JVM 必需的参数（定义在 cli/jdk-launch.mjs，两路共用）。
    jvm: true,
    support: "jdk-support",
    hasAuth: false,
    skill: "cli-jdk",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 1024,
    rssLimitKb: 3_145_728,
    depsSubdir: "jdk-cache",
    // 1.7.5：项目级依赖环境变量。{deps} 由启动器按当前工作区展开，规则文件里保留字面量。
    depsEnv: {
      GRADLE_USER_HOME: "{deps}/gradle-home",
      MAVEN_OPTS: "-Dmaven.repo.local={deps}/maven-repository",
      ANDROID_USER_HOME: "{deps}/android-home",
    },
    // 会编译：启动器放行「当前工作区里编出来的 glibc 程序」（jlink 生成的镜像里的 bin/java 是工作区里的 glibc 程序）。
    builds: true,
    // 嵌套启动（JVM 起 javac 的子进程、Gradle daemon 起 JVM）时原样传给子进程的环境变量前缀；
    // 上限 8 个、每个最长 64 字节，是启动器的硬限制。
    passthrough: ["JAVA", "JDK", "GRADLE", "KOTLIN", "ANDROID", "MAVEN", "ZCODE_JAVA", "CLASSPATH"],
    license: "GPL-2.0-with-classpath-exception",
    upstream: "https://adoptium.net/",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    cc: { headers: ["{tool}/include", "{tool}/include/linux"] },
  },
  {
    name: "dart",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "Dart（外置）",
    kind: "glibc",
    version: "3.13.7",
    displayVersion: "3.13.7",
    description: "官方 Dart SDK 3.13.7：写、编、跑 Dart 程序（dart run / compile / pub / analyze / test）；编出来的可执行文件可以在当前工作区里直接运行。",
    url: DART_URL,
    mirrors: DART_MIRRORS,
    urls: makeUrls(DART_URL, DART_MIRRORS),
    sha256: "887cbb763bc4a1d6f3d7c34a6ea08f0f05211807abf98c06d6e4263907ccac1a",
    bytes: 236443245,
    downloadBytes: 236443245,
    // 整棵树（1047 个文件、32 个可执行文件），已定不裁剪：裁掉用不上的 7 个文件（3 个 sanitizer 版运行时 + 4 个 .sym）只省 38 MB。
    installedBytes: 675146306,
    // 官方包是一个 zip、里面是整棵 dart-sdk/ 目录树（zip-tree：先读中央目录、核完再落盘，见 cli/tar.mjs）；去掉顶层目录，直接落在工具目录根上。
    archive: "zip-tree",
    stripPrefix: "dart-sdk/",
    // 只有一个入口：子命令写成 dart <子命令>（dart run / compile / pub / analyze / test …）。
    executable: "bin/dart",
    hasAuth: false,
    // 1.7.5：pub 缓存按项目隔离。
    depsSubdir: "pub-cache",
    depsEnv: { PUB_CACHE: "{deps}" },
    skill: "cli-dart",
    // 手机内置没有 Dart，没有「和内置工具重叠」要仲裁的对象：和 curl / Rust / libtv 一样只有开关、不配两档。
    modes: null,
    defaultMode: null,
    // 启动前预留 512 MB（实测常见峰值 130–180 MB 的三倍，和 ffmpeg 一样）；运行期看门狗 1.5 GB。
    // Dart 自己不设内存上限，程序申请多少就涨多少（实测申请 2 GB 也跑得动）——超过 1.5 GB 被 cli_run 停掉是有意的。
    memoryMb: 512,
    rssLimitKb: 1_572_864,
    // 会编译：启动器放行「当前工作区里编出来的 glibc 程序」（dart compile exe 的产物）。
    builds: true,
    // 清单里钉死的 pub 源（国内镜像）：启动器按它设死 PUB_HOSTED_URL，模型和工具自己都改不了（engine/guard-rules.cjs 把这一项
    // 写进规则文件）。不放行进环境白名单——放行的话模型能自己把这个变量指到任意主机。
    pubHosted: "https://pub.flutter-io.cn",
    license: "BSD-3-Clause",
    upstream: "https://dart.dev/",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    cc: { headers: ["{tool}/include"] },
  },
  {
    name: "r",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "R工程（外置）",
    kind: "glibc",
    version: "4.5.1",
    displayVersion: "4.5.1",
    description: "R 4.5.1（CRAN 的 Debian 11 官方包）：统计计算、数据处理、建模和出图（png / svg / pdf）；预装 base 和 15 个推荐包，装不了新版本的包（没有编译器）。",
    archive: "deb-pick",
    packages: R_PACKAGES,
    // 整组包的指纹（registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）：按清单顺序把每个包的
    // 「归档路径 + 空格 + sha256 + 换行」拼起来再算一次 sha256。+ 91 个包的总下载字节数。
    sha256: "7bf25ebd697b75194f4eb92ad1bbb9b75975a0be71c15b91bc2027e0d4a9926f",
    bytes: 89226950,
    downloadBytes: 89226950,
    // 装好的真实字节：真机上装完量的（1232 个文件 = 包里取的 1213 个 + 附件 19 个；1.7.0 补了 X11 的三个库和 R_X11.so）。
    // 附件里的 fonts.conf 是模板展开出来的，路径长度不一样的设备上会差几个字节。
    installedBytes: 152279441,
    executable: "usr/lib/R/bin/exec/R",
    // Rscript = R 本体加 --slave --no-echo -f <脚本>。不走官方的 Rscript 可执行文件：它要去 exec 包里 bin/R 那个 /bin/sh 脚本。
    programs: { "r-script": { program: "usr/lib/R/bin/exec/R", prepend: ["--slave", "--no-echo", "-f"], label: "Rscript" } },
    // 附件（engine/cli/r-support）：locale 数据、R 的 etc 配置、fontconfig 配置模板（装的时候展开）。
    support: "r-support",
    // 启动器按它设死的环境变量（{tool} / {home} 由 engine/guard-rules.cjs 展开成这个工具的目录和家）。
    // R_HOME / R_SHARE_DIR 必须给：入口直接是 usr/lib/R/bin/exec/R，不经过会设这两项的 R 包装脚本，而 share 不在 R_HOME 下面。
    // 库路径只认 R_LIBS_SITE / R_LIBS_USER 这两条（Renviron、Renviron.site 里都不设）。FONTCONFIG_PATH：fontconfig 的配置在附件里。
    // LC_ALL：和附件里的 locale/C.UTF-8 数据配套。
    // 这里只能写只管工具自己的变量（LC_ALL / LANG / R_* / FONTCONFIG_PATH 这些）：启动器自己拥有的名字（LD_*、PATH、HOME、
    // ZCODE_* 这些）两边都拦——guard-rules.cjs 不写进规则文件，启动器解析到就丢掉。
    env: {
      R_HOME: "{tool}/usr/lib/R",
      R_SHARE_DIR: "{tool}/usr/share/R/share",
      R_LIBS_SITE: "{tool}/usr/lib/R/library",
      FONTCONFIG_PATH: "{tool}/etc/fonts",
      LC_ALL: "C.UTF-8",
    },
    // 1.7.5：R_LIBS_USER 从静态 env 挪到 depsEnv（启动器在静态 env 之后设，避免旧值盖新值）。
    depsSubdir: "r-lib",
    depsEnv: { R_LIBS_USER: "{deps}" },
    // 手机内置没有 R，没有「和内置工具重叠」要仲裁的对象：和 curl / Dart 一样只有开关、不配两档。
    // 不编译（没有编译器），不给 passthrough（环境面越小越好，和 Dart 一样）。
    hasAuth: false, skill: "cli-r", modes: null, defaultMode: null,
    // 启动前预留 512 MB、运行期看门狗 1.5 GB（真机实测峰值 51–310 MB：启动 → 写 100 万行 CSV）。
    memoryMb: 512, rssLimitKb: 1_572_864, builds: false,
    license: "GPL-2.0-or-later / GPL-3.0",
    upstream: "https://www.r-project.org/",
    memoryNote: "建议 8 GB 内存及以上的手机使用。",
    cc: { headers: ["{engine}/cli/r-include"] },
  },
  // 科学计算（1.7.0）：外置 GNU Octave 6.2.0——开源软件，不是 MATLAB（说明里要写明，用户定的），语法和 MATLAB 高度兼容。
  // 用户已定（调研分支那一轮）：只算不画——手机上 Octave 自己起 gnuplot 那一步过不去，画图交给内置 Python 的 matplotlib；
  // 版本钉死 Debian 11 的 6.2.0（Debian 12 的包要 glibc 2.32 以上，App 自带 2.31 加载不了）；启动前预留 256 MB、看门狗 1.5 GB；
  // 没有两档（App 里没有内置 Octave）。入口不写 C、也不编包装程序（调研稿的 octave-shim 不要）：OCTAVE_HOME / OCTAVE_EXEC_HOME
  // 这两条由启动器按下面的 env 设死（和 R 同一个机制），不配 passthrough、不标 jvm（标了 cli_run 会把 JVM 参数塞给 octave-cli）。
  {
    name: "octave",
    // 1.7.2（用户定：全部老工具一起开）：本地时区跟设备走。启动器读系统的 persist.sys.timezone，设 TZ，并把引擎目录里
    // 共用的时区库（engine/zoneinfo）交给它（TZDIR / PYTHONTZPATH）。没声明这个字段的工具行为不变。
    systemTimezone: true,
    displayName: "科学计算（外置）",
    kind: "glibc",
    version: "6.2.0",
    displayVersion: "6.2.0",
    description: "GNU Octave 6.2.0（开源软件，不是 MATLAB；语法和 MATLAB 高度兼容）：矩阵运算、解方程、FFT、拟合这类数值计算；只能算不能画图，要图就把结果存成 CSV 交给 Python 画。",
    archive: "deb-pick",
    packages: OCTAVE_PACKAGES,
    // 整组包的指纹、下载字节、装好字节：生成器算出来的常量（算法和 r 条目一样，见 octave-packages.mjs 的文件头）。
    sha256: OCTAVE_PACKAGES_SHA256,
    bytes: OCTAVE_DOWNLOAD_BYTES,
    downloadBytes: OCTAVE_DOWNLOAD_BYTES,
    installedBytes: OCTAVE_INSTALLED_BYTES,
    // 只有一个入口：包里的 usr/bin/octave-cli，落到 bin/octave-cli。子命令 / 脚本都写成 octave <参数>（octave 脚本.m、octave --eval "…"）。
    executable: "bin/octave-cli",
    // 附件（engine/cli/octave-support，由 tools/build-octave-packages.py 产出）：一份裁过的 PKG_ADD（原装那句 gnuplot 探测和
    // 没带的音频模块 autoload 都去掉了，原装的不落盘）和 locale/C.UTF-8/（12 个文件，不设的话中文文件名和中文输出都会变成 ?）。
    support: "octave-support",
    hasAuth: false,
    skill: "cli-octave",
    modes: null,
    defaultMode: null,
    // Octave 自己的基线只有 40 MB 左右，内存全看矩阵多大（实测典型脚本 36–48 MB，2000² 的方程组 741 MB）。
    memoryMb: 256,
    rssLimitKb: 1_572_864,
    builds: false,
    // Octave 编在二进制里的搜索路径只认 OCTAVE_HOME / OCTAVE_EXEC_HOME（脚本目录、模块目录都从它们拼）：都指工具目录本身。
    // LC_ALL：glibc 2.31 没有内置 UTF-8 locale，不设中文文件名会坏（调研稿实测只要这一个变量、不用 locale 数据文件）。
    env: {
      OCTAVE_HOME: "{tool}",
      OCTAVE_EXEC_HOME: "{tool}",
      LC_ALL: "C.UTF-8",
    },
    license: "GPL-3.0-or-later",
    upstream: "https://octave.org/",
    memoryNote: "建议 8 GB 内存及以上的手机使用。",
    cc: { headers: [], unavailable: "这个版本没带 Octave 开发包（没有 mkoctfile 和 octave 头）；.oct 是 C++ ABI，只支持 C 的 cc 编不了" },
  },
  {
    name: "php",
    displayName: "PHP（外置）",
    kind: "glibc",
    version: "8.4.29",
    displayVersion: "8.4.29",
    description: "PHP 8.4（Debian 13 官方包，命令行 php）：跑 PHP 脚本、连 SQLite、处理图片（gd）、发 HTTPS 请求、用 Composer 管依赖；没有 fpm / apache / pear / mysqli，不能用 mail()、System V IPC、FFI。下载约 35 MB、装好约 111 MB。",
    archive: "deb-pick",
    packages: PHP_PACKAGES,
    // 整组包的指纹、下载字节、装好字节：生成器算出来的常量（算法和 R / Octave 一样，见 php-packages.mjs 的文件头）。
    sha256: PHP_PACKAGES_SHA256,
    bytes: PHP_DOWNLOAD_BYTES,
    downloadBytes: PHP_DOWNLOAD_BYTES,
    installedBytes: PHP_INSTALLED_BYTES,
    // 只有一个入口：包里的 usr/bin/php8.4，落到 bin/php（php 脚本.php、php -r "…"）。
    executable: "bin/php",
    // 附件（engine/cli/php-support，由 tools/build-php-packages.py 产出）：配置模板 etc/php/conf.d/zz-zcode.ini.tmpl
    // （扩展目录、要开的扩展、证书、临时目录；安装时 {tool} / {home} 换成真实路径）、公共 CA 根证书包 etc/ssl/cacert.pem、SOURCES.txt。
    support: "php-support",
    hasAuth: false,
    // 1.7.5：Composer 下载缓存按项目隔离；Composer 配置/认证仍留在工具家。
    depsSubdir: "composer-cache",
    depsEnv: { COMPOSER_CACHE_DIR: "{deps}" },
    skill: "cli-php",
    modes: null,
    defaultMode: null,
    // 内存（2026-12-18 和用户对齐）：启动前预留 256 MB（和外置 Python / Octave 一样）；运行期看门狗 1 GB（真机实测最高 458 MB
    // 的 2 倍余量；不限上限一直分配时实测 1.15 秒被看门狗停掉、退出码 125）。PHP 自己的 memory_limit 保持内置默认 128M
    // （没有在 ini 里设；脚本可以用 -d memory_limit=… 自己调，看门狗仍是硬上限）。
    memoryMb: 256,
    rssLimitKb: 1_048_576,
    builds: false,
    // 目录级路径重定向：Debian 编的 PHP 把时区数据库的路径写死成 /usr/share/zoneinfo（二进制里没有环境变量可改），安卓上没有这个
    // 目录。清单的包里带了 tzdata 的时区文件（落在 usr/share/zoneinfo/**），由启动器告诉垫片把这个前缀改到工具目录里
    // （垫片的 ZC_PATH_REDIRECT；护栏不动，它按原始路径判，实际读的是工具目录里只读的数据）。
    redirect: {
      "/usr/share/zoneinfo": "{tool}/usr/share/zoneinfo",
    },
    // 这个工具用第二套 glibc（2.41，engine/glibc241/ + 安装库目录里的 libld241.so）：PHP / ImageMagick / C# 三个写这一项用 2.41，其余 9 个不写、照旧 2.31。
    // PHP 8.4 的官方包（Debian 13）要 GLIBC_2.38 的符号，2.31 加载不了；而能配 2.31 的 PHP 官方包只有早已停止支持的 7.4
    // （Debian 11 / Ubuntu 20.04 自带的那一版，给它们编 PHP 8 的第三方仓库也都删了）。
    glibc: "241",
    // PHP 不带主 php.ini 也能跑，只靠扫描目录里的配置（PHP 没有主 ini 时 Loaded Configuration File 是 none，扫描目录照读）。
    // LC_ALL：glibc 2.35 起 C.UTF-8 是内置 locale，不用带 locale 数据文件。
    env: {
      PHP_INI_SCAN_DIR: "{tool}/etc/php/conf.d",
      LC_ALL: "C.UTF-8",
    },
    license: "PHP-3.01",
    upstream: "https://www.php.net/",
    // 用户 2026-12-18 定：PHP 建议 8 GB 及以上（预留 256 MB、看门狗 1 GB，和科学计算同一档）。
    memoryNote: "建议 8 GB 内存及以上的手机使用。",
    cc: { headers: [], unavailable: "这个版本没带 PHP 开发包（没有 php.h / phpize / php-config）；FFI 没开" },
  },
  {
    // ImageMagick（外置，1.7.2）：Debian 13 官方包，全部都装（133 个格式模块 + HEIC / AVIF 读写插件 + Ghostscript 10.05 + 文泉驿两个中文字体）。
    // 用户 2026-12-18 定：基线是第二套 glibc（2.41）；档位只管模型平时先用内置还是先用外置，不影响装多少；护栏不动，
    // 安全加固都在 ImageMagick 自己的配置里（附件的 policy.xml）；内存建议 8 GB。包清单由 tools/build-imagemagick-packages.py 生成。
    name: "imagemagick",
    displayName: "ImageMagick（外置）",
    kind: "glibc",
    glibc: "241",
    version: "7.1.1",
    displayVersion: "7.1.1-43",
    description: "ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）：补足内置做不到的 TIFF / PSD / 相机 RAW / SVG、透明通道、多图合成、动图逐帧、批量处理、精细滤镜和文字排版，以及 PS / EPS 栅格化（Ghostscript）和 PDF 页面图复杂后处理；普通 PDF 优先 document_screenshot / 内置 pdftoppm。下载约 52 MB、装好约 147 MB。",
    archive: "deb-pick",
    packages: IMAGEMAGICK_PACKAGES,
    // 整组包的指纹、下载字节、装好字节：生成器算出来的常量（算法和 R / Octave / PHP 一样）。
    sha256: IMAGEMAGICK_PACKAGES_SHA256,
    bytes: IMAGEMAGICK_DOWNLOAD_BYTES,
    downloadBytes: IMAGEMAGICK_DOWNLOAD_BYTES,
    // 生成器产出 = 包里取的 151,497,378 + 附件模板原大小 2,028,984；pad 实装 153,529,986，多的 3,624 是 4 个模板展开
    // （{tool} / {home} 换成真实路径）后变长的部分，随路径长度变化，所以清单数按生成器的写。
    installedBytes: IMAGEMAGICK_INSTALLED_BYTES,
    // 包里只有一个真程序 usr/bin/magick-im7.q16，落到 bin/magick。convert / identify 这些在 Debian 里是指向它的软链，
    // 解包器不落盘软链，所以对外用工具名 imagemagick 做主入口（shell 主函数 imagemagick …；cli_run name=imagemagick 不传 program），
    // 8 个子命令做成映射入口（shell 同名函数 convert …；cli_run 传 program=convert 等、prepend 补子命令，args 不重复子命令）。
    executable: "bin/magick",
    programs: {
      convert: { program: "bin/magick", prepend: ["convert"], label: "convert（= imagemagick convert：改图、转格式）" },
      identify: { program: "bin/magick", prepend: ["identify"], label: "identify（看尺寸、格式、EXIF）" },
      mogrify: { program: "bin/magick", prepend: ["mogrify"], label: "mogrify（原地批量改）" },
      composite: { program: "bin/magick", prepend: ["composite"], label: "composite（合成）" },
      montage: { program: "bin/magick", prepend: ["montage"], label: "montage（拼图 / 联系表）" },
      compare: { program: "bin/magick", prepend: ["compare"], label: "compare（比较两张图）" },
      conjure: { program: "bin/magick", prepend: ["conjure"], label: "conjure（跑 MSL 脚本；策略里默认关了）" },
      stream: { program: "bin/magick", prepend: ["stream"], label: "stream（按矩形流式取像素）" },
    },
    // 附件（engine/cli/imagemagick-support，生成器产出）：加固过的 policy.xml、只留 gs 条目的 delegates.xml（{tool}/bin/gs 绝对路径）、
    // type.xml、fontconfig 的 fonts.conf（都是 *.tmpl）、locale/C.UTF-8/、SOURCES.txt。
    support: "imagemagick-support",
    hasAuth: false,
    skill: "cli-imagemagick",
    // 两档只管路由（MODE_RULES）：默认「省着用」= 内置够用就用内置，内置做不到的才用它；「大活优先」= 成批、大图、多步直接用它。
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    // 内存（pad 上实测峰值后定的）：Q16 一张 1200 万像素的图一份就是 96 MB，常见的操作手里同时有两三份；最大峰值约 446 MB（png→avif），阈值 512 MB / 1.5 GB。
    memoryMb: 512,
    rssLimitKb: 1_572_864,
    builds: false,
    // 7 条，上限是 8。Debian 的构建里没有 MAGICK_HOME，编死的路径（/etc/ImageMagick-7 等）手机上不存在，所以必须指路。
    // 临时目录不用设：它认启动器给的 TMPDIR（工具自己家的 tmp/）。线程数、内存 / 磁盘 / 宽高 / 时间上限写在 policy.xml 里。
    env: {
      MAGICK_CONFIGURE_PATH: "{tool}/etc/ImageMagick-7:{tool}/lib/ImageMagick-7.1.1/config-Q16",
      MAGICK_CODER_MODULE_PATH: "{tool}/lib/ImageMagick-7.1.1/modules-Q16/coders",
      MAGICK_CODER_FILTER_PATH: "{tool}/lib/ImageMagick-7.1.1/modules-Q16/filters",
      LIBHEIF_PLUGIN_PATH: "{tool}/lib/libheif/plugins",
      FONTCONFIG_PATH: "{tool}/etc/fonts",
      // Ghostscript 的资源目录和字体目录也是编死的绝对路径（libgs 里：/usr/share/ghostscript/10.05.1/…）。它认 GS_LIB。
      GS_LIB: "{tool}/share/ghostscript/10.05.1/Resource/Init:{tool}/share/ghostscript/10.05.1/lib:{tool}/share/ghostscript/10.05.1/Resource:{tool}/share/ghostscript/10.05.1/Resource/Font:{tool}/share/fonts",
      LC_ALL: "C.UTF-8",
    },
    license: "ImageMagick License（类 Apache-2.0）+ 各依赖库许可见 LICENSES/",
    upstream: "https://imagemagick.org/",
    memoryNote: "建议 8 GB 内存及以上的手机使用。",
    cc: { headers: [] },
  },
  {
    // C#（外置，1.7.2）：微软官方 .NET 10 SDK（长期支持版，支持到 2028-11），linux-arm64 的 tar.gz，整棵树（没有最外层目录）。
    // 要第二套 glibc（2.41）：SDK 自己只要 GLIBC 2.27，但附加的 OpenSSL 要 2.38、语言包 ICU 要 GLIBCXX 3.4.32（Debian 13 的 libstdc++）。
    // 没在真机上验过的前提（调研第八节）：JIT 的可执行内存（memfd_create 在不在安卓的系统调用白名单里）、MSBuild 起子进程、
    // 本地套接字、NuGet 走 HTTPS——真机探针过了才算数。
    name: "dotnet",
    displayName: "C#（外置）",
    kind: "glibc",
    glibc: "241",
    version: "10.0.405",
    displayVersion: "10.0.405",
    description: "微软官方 .NET 10 SDK（长期支持版）：新建、编译、运行、测试、发布 C# 工程，自带 ASP.NET Core；下载源只有微软官方服务器。下载约 237 MB、装好约 689 MB。",
    url: DOTNET_URL,
    mirrors: DOTNET_MIRRORS,
    urls: makeUrls(DOTNET_URL, DOTNET_MIRRORS),
    sha256: DOTNET_SHA256,
    bytes: DOTNET_BYTES,
    downloadBytes: DOTNET_BYTES + DOTNET_EXTRA_BYTES,
    installedBytes: DOTNET_INSTALLED_BYTES,
    archive: "tar-gz-tree",
    // SDK 装好 645.6 MiB，整树解包的默认上限是 512 MiB：按工具放宽到 768 MiB（安装器的 maxTotalBytes，别的工具照旧 512）。
    maxTotalBytes: 768 * MB,
    // 主包之外的两个 .deb（OpenSSL + ICU），解到同一个工具目录的 lib/ 下。
    extraPackages: DOTNET_EXTRA_PACKAGES,
    // 只有微软一个源：225 MB 在慢网络下 10 分钟下不完，这一个工具的下载总时限放宽到 20 分钟（别的工具照旧 10 分钟）。
    downloadTimeoutMs: 20 * 60_000,
    // 只有一个入口，就在工具目录的根上；子命令写成 dotnet <子命令>。
    executable: "dotnet",
    hasAuth: false,
    // 1.7.5：NuGet 包和 HTTP 缓存按项目隔离；NuGet.Config 仍在工具家。
    depsSubdir: "nuget",
    depsEnv: {
      NUGET_PACKAGES: "{deps}/packages",
      NUGET_HTTP_CACHE_PATH: "{deps}/http-cache",
    },
    skill: "cli-dotnet",
    // App 里没有内置 .NET，不配两档。
    modes: null,
    defaultMode: null,
    // 内存（pad 上实测峰值后定的）：峰值 65–176 MB，阈值 768 MB / 2 GB。
    memoryMb: 768,
    rssLimitKb: 2_097_152,
    // dotnet build 编出来的 apphost 是当前工作区里的 glibc 程序，经启动器跑（和 Rust / JDK / Dart 一样放行）。
    builds: true,
    // 官方的 dotnet 一启动就 realpath("/proc/self/exe")，接着要求文件名正好是 dotnet——经加载器启动时那个路径是加载器，
    // 它会直接退出。垫片据实回答（按工具开关，见 glibc-shim.c 的 2.2）。
    selfExe: true,
    // 本地时区跟设备走（启动器设 TZ；.NET 靠 TZ + 自带的 ICU 拿到本地时区）。
    systemTimezone: true,
    // 工具自己再起 dotnet（MSBuild 节点、dotnet run、编译服务）是嵌套启动，父进程给的变量只按这几个前缀带下去。
    passthrough: ["DOTNET", "NUGET", "MSBUILD", "MSBuild"],
    // 清单的 env 最多 8 条，下面正好 8 条（带了语言包，不需要「不变文化」那条）。
    env: {
      DOTNET_ROOT: "{tool}",
      DOTNET_CLI_TELEMETRY_OPTOUT: "1",
      DOTNET_NOLOGO: "1",
      DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
      DOTNET_GENERATE_ASPNET_CERTIFICATE: "false",
      MSBUILDDISABLENODEREUSE: "1",
      UseSharedCompilation: "false",
      DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: "1",
    },
    support: "dotnet-support",
    // 往工具的家预置 NuGet 的源配置（官方 + 华为云，用户定：一键安装、不让用户手动配）；只补缺的，不覆盖已有的。
    // 放在 <家>/.nuget/NuGet/NuGet.Config：pad 上实测这版 NuGet 只读这里，不读调研方案假设的 ~/.config/NuGet/。
    homeSupport: "dotnet-home-support",
    license: "MIT（.NET SDK）；OpenSSL、ICU 的许可见 LICENSES/",
    upstream: "https://dotnet.microsoft.com/",
    // 用户 2026-12-18 定：C# 建议 12 GB 及以上（会编译，和 JDK / Rust / Dart 同一档）。
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    cc: { headers: [] },
  },
  {
    // SQLLine（外置，1.7.4）：外置 JDK 的可选子项。自己目录里有 SQLLine 和 SQLite / MySQL / PostgreSQL 三个驱动的 jar，
    // 以及从 sqlite-jdbc 里取出的原生库，启动时借外置 JDK 的 bin/java（runtime / requires 指向 jdk）；安装前 jdk 必须已装且没被停用。
    name: "sqlline",
    systemTimezone: true,
    displayName: "SQLLine（外置）",
    kind: "glibc",
    version: SQLLINE_VERSION,
    displayVersion: SQLLINE_VERSION,
    description: "SQLLine 1.12.0：命令行里的 SQL 控制台（JDBC），自带 SQLite、MySQL、PostgreSQL 三个 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15），能直接打开工作区里的 .sqlite / .db 文件，也能连 MySQL / PostgreSQL，是内置 SQLite 的高阶替代。它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）。下载约 19 MB、装好约 20 MB。",
    archive: "files",
    packages: SQLLINE_PACKAGES,
    extract: [SQLLINE_NATIVE_EXTRACT],
    downloadBytes: SQLLINE_DOWNLOAD_BYTES,
    installedBytes: SQLLINE_INSTALLED_BYTES,
    // 只是「装好了」的标记文件（相对自己的目录）：安装记录、已装判断、shell 函数的「装没装」都看它。
    executable: "lib/sqlline-1.12.0-jar-with-dependencies.jar",
    runtime: "jdk",
    requires: "jdk",
    launch: {
      program: "bin/java",
      jvm: [
        "-Dorg.jline.terminal.jna=false",
        "-Dorg.jline.terminal.jansi=false",
        "-Dorg.jline.terminal.exec=false",
        "-Dorg.jline.terminal.dumb=true",
        "-Dorg.sqlite.lib.path={tool}/lib/native",
      ],
      classpath: SQLLINE_CLASSPATH,
      main: "sqlline.SqlLine",
      defaults: [
        ["maxWidth", "200"],
        ["connectInteractionMode", "notAskCredentials"],
        ["isolation", "TRANSACTION_SERIALIZABLE"],
        ["silent", "true"],
      ],
    },
    jvm: true,
    heap: "256m",
    hasAuth: false,
    skill: "cli-sqlline",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 256,
    rssLimitKb: 1_048_576,
    builds: false,
    support: "sqlline-support",
    license: "BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）",
    upstream: "https://github.com/julianhyde/sqlline",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    // 1.7.4 的 cc 目标表每个工具都要有一项；SQLLine 没有 C 开发头，不支持 cc。
    cc: { headers: [] },
  },
  {
    // SSH（外置，1.7.4）：OpenSSH 客户端 10.0p2（包文件名是 openssh-client_10.0p1-7+deb13u4，但二进制自报 10.0p2），Debian 13 官方 18 个包（glibc 2.41）。做法 A：只当普通工具、给模型用；
    // 全部可执行文件都装（要生成密钥、传文件、端口转发）。只能密钥认证（没有伪终端）、只能 IPv4；密钥和 known_hosts 在工具的家
    // files/cli-home/ssh/.ssh/，模型用 ssh-keygen 生成，公钥打给用户去加。passwd: true 让启动器设 ZC_PASSWD（垫片如实回答
    // getpwuid / getpwnam），否则安卓上没有 /etc/passwd，ssh 一启动就 exit(255)。包清单由 tools/build-ssh-packages.py 生成。
    name: "ssh",
    displayName: "SSH（外置）",
    kind: "glibc",
    glibc: "241",
    version: SSH_VERSION,
    displayVersion: SSH_VERSION,
    description:
      "OpenSSH 10.0p2 客户端（Debian 13 官方包）：ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent，能连远程主机执行命令、传文件、做端口转发，也能让 git 走 SSH；只能密钥认证、没有交互终端、只能连 IPv4。下载约 5 MB、装好约 15 MB。",
    archive: "deb-pick",
    packages: SSH_PACKAGES,
    // 整组包的指纹、下载字节、装好字节：生成器算出来的常量（算法和 R / Octave / PHP 一样，见 ssh-packages.mjs 的文件头）。
    sha256: SSH_PACKAGES_SHA256,
    bytes: SSH_DOWNLOAD_BYTES,
    downloadBytes: SSH_DOWNLOAD_BYTES,
    installedBytes: SSH_INSTALLED_BYTES,
    // 入口 bin/ssh；其余可执行文件登记成程序入口，用 cli_run 的 program 选（或直接用同名 shell 函数）。
    executable: "bin/ssh",
    programs: {
      scp: "bin/scp",
      sftp: "bin/sftp",
      "ssh-keygen": "bin/ssh-keygen",
      "ssh-keyscan": "bin/ssh-keyscan",
      "ssh-add": "bin/ssh-add",
      "ssh-agent": "bin/ssh-agent",
    },
    // 附件（engine/cli/ssh-support，由 tools/build-ssh-packages.py 产出）：只有 SOURCES.txt。
    support: "ssh-support",
    hasAuth: false,
    skill: "cli-ssh",
    modes: null,
    defaultMode: null,
    // 内存：客户端典型峰值十几 MB，启动前预留 64 MB（和 curl 一样）；运行期看门狗在真机量完之前先不开（null）。
    memoryMb: 64,
    rssLimitKb: null,
    builds: false,
    // 1.7.4：垫片按 ZC_PASSWD 如实回答 getpwuid / getpwnam（家就是工具的家）。没有它 ssh 启动即 exit(255)。
    passwd: true,
    license: "OpenSSH 许可（BSD 式）+ 各依赖库许可见 LICENSES/",
    upstream: "https://www.openssh.com/",
    memoryNote: "",
    cc: { headers: [] },
  },
  {
    // OCR（外置，1.7.5）：借外置 Python；14 个 wheel + 4 个模型随载荷带齐（det / rec / 字典是 PP-OCRv6 small，
    // 方向分类是 PP-OCRv4 mobile，不是同一个模型代际），不运行时下载；静态 env LC_ALL=C.UTF-8 让三条启动路一致。
    name: "ocr",
    displayName: "OCR（外置）",
    kind: "glibc",
    version: OCR_VERSION,
    displayVersion: OCR_VERSION,
    description:
      "PP-OCRv6 small 中文 / 英文 OCR（Apache-2.0，不用 OpenCV）：识别工作区里的图片，输出文本或带坐标的 JSON；借外置 Python 3.13 运行，要先装好并打开 Python（外置）。下载约 93 MB，首次在项目里运行会离线解压约 167 MB 到项目依赖目录。",
    archive: "files",
    packages: OCR_PACKAGES,
    sha256: OCR_PACKAGES_SHA256,
    bytes: OCR_DOWNLOAD_BYTES,
    downloadBytes: OCR_DOWNLOAD_BYTES,
    installedBytes: OCR_INSTALLED_BYTES,
    executable: "bin/ocr_main.py",
    runtime: "python",
    requires: "python",
    launch: { mode: "python", program: "bin/python3.13", args: ["-I"], main: "bin/ocr_main.py", defaults: [] },
    env: { LC_ALL: "C.UTF-8" },
    depsSubdir: "ocr-site",
    support: "ocr-support",
    hasAuth: false,
    skill: "cli-ocr",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 768,
    rssLimitKb: 1572864,
    builds: false,
    systemTimezone: true,
    downloadTimeoutMs: 15 * 60_000,
    license: "Apache-2.0（RapidOCRLite 代码 / PP-OCRv6 small det/rec + PP-OCRv4 mobile 方向分类 / PaddleOCR）+ MIT（onnxruntime）+ 各依赖许可见 LICENSES/",
    upstream: "https://github.com/RapidAI/RapidOCRLite",
    memoryNote: "建议 8 GB 内存及以上的手机使用；大图或多页建议分批，最长边限制 1600。",
    cc: { headers: [], unavailable: "这个工具没有 C 开发头，不支持 cc" },
  },
  {
    // LaTeX（外置，1.7.5）：Debian 11 的 TeX Live 2020，借外置 Python；宏包 / 字体载荷首次离线解到项目依赖。
    name: "latex",
    displayName: "LaTeX（外置）",
    kind: "glibc",
    version: LATEX_VERSION,
    displayVersion: LATEX_VERSION,
    description:
      "XeLaTeX + ctex + Fandol 中文排版（TeX Live 2020）：把工作区里的 .tex 编成文字可选中的 PDF，支持公式和常用宏包；借外置 Python 3.13 运行，要先装好并打开 Python（外置）。下载约 122 MB、装好约 141 MB，首次项目运行再离线解出约 87 MB。",
    archive: "files",
    packages: LATEX_PAYLOAD_PACKAGES,
    extraPackages: LATEX_RUNTIME_PACKAGES,
    sha256: LATEX_PACKAGES_SHA256,
    bytes: LATEX_DOWNLOAD_BYTES,
    downloadBytes: LATEX_DOWNLOAD_BYTES,
    installedBytes: LATEX_INSTALLED_BYTES,
    executable: "bin/latex_main.py",
    runtime: "python",
    requires: "python",
    launch: { mode: "python", program: "bin/python3.13", args: ["-I"], main: "bin/latex_main.py", defaults: [] },
    depsSubdir: LATEX_DEPS_SUBDIR,
    depsEnv: LATEX_DEPS_ENV,
    env: LATEX_ENV,
    support: "latex-support",
    hasAuth: false,
    skill: "cli-latex",
    modes: null,
    defaultMode: null,
    memoryMb: 512,
    rssLimitKb: 1572864,
    builds: false,
    systemTimezone: true,
    downloadTimeoutMs: 30 * 60_000,
    license: "TeX Live 汇编许可（LPPL / GPL / OFL 等，逐包见 LICENSES/）",
    upstream: "https://tug.org/texlive/",
    memoryNote: "建议 8 GB 内存及以上的手机使用；大文档编译期间不要并行 OCR / 大计算。",
    cc: { headers: [], unavailable: "这个工具没有 C 开发头，不支持 cc" },
  },
  {
    // Pandoc（外置，1.7.7）：通用文档格式转换器，Debian 13 官方包 pandoc 3.1.11.1（包文件名 pandoc_3.1.11.1+ds-2，二进制自报 3.1.11.1）
    // + pandoc-data（默认模板、docx 参考样式等数据文件）+ 依赖闭包（libgmp / libffi / libyaml / liblua5.4 / libnuma）；包里只有一个
    // 真程序 usr/bin/pandoc，落到 bin/pandoc。独立工具：自己就是原生程序，不借任何运行时（没有 requires / runtime / launch），只有开关、
    // 没有档位。做法 A：只当普通工具、给模型用；输入输出都在当前工作区。二进制要 GLIBC_2.38 的符号，用第二套 glibc（2.41）。
    // 没有 PDF 引擎：要可选文字的 PDF，先用它生成 .tex，再交给 LaTeX（外置）编译（两段式，工作区交接，不跨工具调用）。
    // 包清单由 tools/build-pandoc-packages.py 生成。
    name: "pandoc",
    displayName: "Pandoc（外置）",
    kind: "glibc",
    glibc: "241",
    version: "3.1.11.1+ds-2",
    displayVersion: "3.1.11.1+ds-2",
    description:
      "Pandoc 3.1.11.1（Debian 13 官方包，通用文档格式转换器）：把工作区里的 Markdown / HTML / docx / epub / odt / rst / org / textile / man / docbook 等转成 docx / pptx / html / epub / odt / LaTeX 等常用格式，补内置文档工具做不到的整篇互转和 rst / org / textile / man / docbook 等文本标记格式读写（读不了 doc / ppt / pptx，pptx 只写不读）；不能直接出 PDF——要可选文字的中文 PDF，先用它生成 .tex 再交给 LaTeX（外置）编译。下载约 27 MB、装好约 206 MB。",
    archive: "deb-pick",
    packages: PANDOC_PACKAGES,
    // 安装内容指纹（含全部附件 zcode.latex / styles.xml / SOURCES.txt / LICENSES）：PANDOC_CONTENT_SHA256 =
    // sha256(PANDOC_PACKAGES_SHA256 + 换行 + PANDOC_SUPPORT_SHA256 + 换行)。指纹只用于完整性/来源核对，不触发更新或附件修复；
    // 同 version 重复安装保持 already，需要当前钉死附件时由用户卸载后重新安装。
    sha256: PANDOC_CONTENT_SHA256,
    bytes: PANDOC_DOWNLOAD_BYTES,
    downloadBytes: PANDOC_DOWNLOAD_BYTES,
    installedBytes: PANDOC_INSTALLED_BYTES,
    // 下载 / 解包阶段磁盘峰值上界（含解包时未压缩 data.tar 临时文件与未删 .deb；解完一个 deb 立即删该 deb）：空间预检再加上旧目录实际字节与 100 MB 余量。
    unpackPeakBytes: PANDOC_UNPACK_PEAK_BYTES,
    // 包里只有一个真程序 usr/bin/pandoc，落到 bin/pandoc（主入口就是它，没有别的入口）。
    executable: "bin/pandoc",
    // 附件（engine/cli/pandoc-support，生成器产出）：给现有 LaTeX 载荷用的精简 LaTeX 模板 zcode.latex、改过中文字体声明的 docx 默认样式
    // （都落在 usr/share/pandoc/data/ 下，随下面的 redirect 被找到）、SOURCES.txt。
    support: "pandoc-support",
    hasAuth: false,
    skill: "cli-pandoc",
    modes: null,
    defaultMode: null,
    // 内存（pad 实测：6.6 MB 的 Markdown（5 万段中文 + 100 个表格）转 DOCX 成功，用时 23 秒，峰值 VmRSS 1,347,464 KB ≈ 1.29 GiB）：
    // 启动前预留 512 MB（和 ImageMagick / R / LaTeX 同一档），运行期看门狗 3 GB（用户定：给大文档留余量；看门狗只在 cli_run 那条路
    // 每秒查 RSS，命令行直跑 / zc-tool run 只有启动前的预算检查）。
    memoryMb: 512,
    rssLimitKb: 3_145_728,
    builds: false,
    // 目录级路径重定向：Debian 编的 Pandoc 使用安装期 /usr/share/pandoc 前缀（默认模板、docx / odt / pptx 参考样式等；
    // 没有环境变量可改，只有命令行 --data-dir），安卓上没有这个目录。数据文件随清单里的 pandoc-data 包落在 usr/share/pandoc/data/**，
    // 由启动器告诉垫片把这个前缀改到工具目录里（垫片的 ZC_PATH_REDIRECT；护栏不动，它按原始路径判，实际读的是工具目录里只读的数据）。
    redirect: PANDOC_REDIRECT,
    // LC_ALL：glibc 2.35 起 C.UTF-8 是内置 locale，不用带 locale 数据文件。
    env: {
      LC_ALL: "C.UTF-8",
    },
    // 跟设备时区走（和多数老工具一致）：启动器设 TZ 并把 engine/zoneinfo 交给 TZDIR，窄权限只读放行 zoneinfoDir；
    // Pandoc 的日期元数据 / Lua os.date() 取本地日期时间更符合文档排版预期（PHP 不读 TZ 才保持默认 UTC，Pandoc 无此问题）。
    systemTimezone: true,
    license: "GPL-2.0-or-later（Pandoc 本体、pandoc-data；模板为 GPL-2.0-or-later / BSD-3-Clause 双许可）+ 各依赖库许可见 LICENSES/",
    upstream: "https://pandoc.org/",
    memoryNote: "建议 8 GB 内存及以上；长文档建议 12 GB。",
    // 1.7.4 的 cc 目标表每个工具都要有一项；Pandoc 没有 C 开发头，不支持 cc。
    cc: { headers: [], unavailable: "这个工具没有 C 开发头，不支持 cc" },
  },
];

/** 这个工具的目录（App 目录下的 files/cli/<名字>）。 */
export function toolDir(appDir, name) {
  return join(appDir, "files", "cli", name);
}

/** 这个工具的家目录。 */
export function homeDir(appDir, name) {
  return join(appDir, "files", "cli-home", name);
}

/** 注册表文件路径。 */
export function registryFile(appDir) {
  return join(appDir, "files", "cli", "registry.json");
}

/** 停用标记目录（files/cli/.disabled）。 */
export function disabledDir(appDir) {
  return join(appDir, "files", "cli", ".disabled");
}

/** 某个工具的停用标记文件（0 字节文件存在才算停用）。 */
export function disabledFile(appDir, name) {
  return join(disabledDir(appDir), name);
}

/** 工具是否被停用（负向标记：文件存在才算停用，老用户升级没有该文件不会被误拦）。 */
export function isDisabled(appDir, name) {
  return existsSync(disabledFile(appDir, name));
}

/** 设置或清除停用标记（true = 写 0 字节文件；false = 删文件）。 */
export function setDisabled(appDir, name, disabled) {
  const file = disabledFile(appDir, name);
  if (disabled) {
    mkdirSync(disabledDir(appDir), { recursive: true });
    writeFileSync(file, "");
  } else {
    rmSync(file, { force: true });
  }
}

/** 已装的清单：{ [名字]: { name, version, kind, installedAt, executable, sha256, enabled, mode, skill } }。读不出来就当空的。 */
export function readRegistry(appDir) {
  try {
    const parsed = JSON.parse(readFileSync(registryFile(appDir), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // 文件不在、或者坏了：当作没装
  }
  return {};
}

/** 写注册表：先写临时文件、再改名（不让看的人读到半截）。 */
export function writeRegistry(appDir, registry) {
  const file = registryFile(appDir);
  mkdirSync(join(appDir, "files", "cli"), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(registry, null, 2) + "\n");
  renameSync(temporary, file);
}

/** 清单里的条目（按名字）。没装过、或者清单里没有，返回 undefined。 */
export function catalogEntry(name) {
  return CATALOG.find((entry) => entry.name === name);
}

/**
 * programs 的一格归一成 { program, prepend, label }，两种写法读起来是同一个形状：
 * - 字符串（老写法，Rust 的 rustc / cargo）：只有相对路径，没有前置参数；
 * - 对象（外置 JDK 的 -m 模块映射入口）：program 是相对路径，prepend 是拼在用户参数前面的前置参数，
 *   label 是给模型看的工具名。写得不对（都不是、program 不是字符串）返回 null。
 */
export function programEntry(value) {
  if (typeof value === "string") return { program: value, prepend: [], label: "" };
  if (value && typeof value === "object" && !Array.isArray(value) && typeof value.program === "string") {
    return {
      program: value.program,
      prepend: Array.isArray(value.prepend) ? value.prepend.map(String) : [],
      label: typeof value.label === "string" ? value.label : "",
    };
  }
  return null;
}

/**
 * 归一化单条注册表记录（全链路唯一实现，不改写磁盘上的注册表）：
 * - enabled: 只有严格的 false 才算关，缺字段一律 true（1.6.6 老用户 libtv 保持开启）
 * - mode: 只对清单声明了 modes 的工具有效；缺字段或非法值回落 defaultMode；无 modes 一律 null
 * - skill: 以清单为准
 */
export function normalizeRecord(entry, record) {
  const raw = record && typeof record === "object" ? record : {};
  const enabled = raw.enabled !== false;
  let mode = null;
  if (entry && Array.isArray(entry.modes) && entry.modes.length > 0) {
    mode = entry.modes.includes(raw.mode) ? raw.mode : (entry.defaultMode ?? entry.modes[0]);
  }
  const skill = entry ? (entry.skill ?? null) : (raw.skill ?? null);
  return {
    name: raw.name ?? entry?.name ?? "",
    version: raw.version ?? "?",
    kind: raw.kind ?? entry?.kind ?? "glibc",
    installedAt: raw.installedAt ?? null,
    executable: raw.executable ?? entry?.executable ?? "",
    sha256: raw.sha256 ?? null,
    enabled,
    mode,
    skill,
  };
}

/** 目录占多少字节（不跟符号链接；读不了的项跳过）。 */
export function directorySize(path) {
  let total = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) walk(full);
        else total += statSync(full).size;
      } catch {
        // 读不了就不算
      }
    }
  };
  walk(path);
  return total;
}

/** 删一个目录（不存在也算成功）。 */
export function removeDirectory(path) {
  if (!existsSync(path)) return;
  rmSync(path, { recursive: true, force: true });
}

/**
 * 已装的工具（归一化后的数组，含 broken 标记）。
 * broken 为 true 表示注册表里有记录，但程序入口文件已不存在。
 */
export function installedTools(appDir) {
  const registry = readRegistry(appDir);
  const result = [];
  for (const [name, record] of Object.entries(registry)) {
    const entry = catalogEntry(name);
    const normalized = normalizeRecord(entry, { ...record, name });
    const dir = toolDir(appDir, name);
    const executablePath = normalized.executable ? join(dir, normalized.executable) : "";
    const broken = !executablePath || !existsSync(executablePath);
    const home = homeDir(appDir, name);
    const installedBytes = broken ? 0 : directorySize(dir);
    const homeBytes = directorySize(home);
    result.push({
      ...normalized,
      displayName: entry?.displayName ?? name,
      displayVersion: entry?.displayVersion ?? normalized.version,
      modes: entry?.modes ?? null,
      // 多个入口（相对工具目录的路径）：cli_run 用 program 选，shell 函数一个入口一个函数。
      programs: entry?.programs ?? null,
      hasAuth: Boolean(entry?.hasAuth),
      installedBytes,
      homeBytes,
      bytes: installedBytes + homeBytes,
      broken,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "en"));
}
