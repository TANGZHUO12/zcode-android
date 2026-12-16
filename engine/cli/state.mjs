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

export const CATALOG = [
  {
    name: "libtv",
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
  },
  {
    name: "python",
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
  },
  {
    name: "ffmpeg",
    displayName: "ffmpeg",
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
  },
  {
    name: "curl",
    displayName: "curl",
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
  },
  {
    name: "rust",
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
  },
  {
    name: "jdk",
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
    // 会编译：启动器放行「当前工作区里编出来的 glibc 程序」（jlink 生成的镜像里的 bin/java 是工作区里的 glibc 程序）。
    builds: true,
    // 嵌套启动（JVM 起 javac 的子进程、Gradle daemon 起 JVM）时原样传给子进程的环境变量前缀；
    // 上限 8 个、每个最长 64 字节，是启动器的硬限制。
    passthrough: ["JAVA", "JDK", "GRADLE", "KOTLIN", "ANDROID", "MAVEN", "ZCODE_JAVA", "CLASSPATH"],
    license: "GPL-2.0-with-classpath-exception",
    upstream: "https://adoptium.net/",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
  },
  {
    name: "dart",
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
