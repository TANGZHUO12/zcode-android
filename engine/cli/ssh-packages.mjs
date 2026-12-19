// 外置 SSH（OpenSSH 客户端，Debian 13 trixie 官方包）的包清单：18 个 .deb，装的时候在设备上逐包下载、
// 校验、只取要的文件（和 curl / PHP / ImageMagick 同一个装法，archive: "deb-pick"）。不自己托管，不用任何私有存储。
//
// 由 tools/build-ssh-packages.py 生成，不要手改：换版本、换文件都在那个脚本里改，然后重新生成：
//   python3 -I tools/build-ssh-packages.py            生成（缓存里没有的 .deb 从公开源下载）
//   python3 -I tools/build-ssh-packages.py --check    只核对、不联网
//
// 版本钉死：openssh-client 1:10.0p1-7+deb13u4（glibc 2.38 符号上限；引擎已有的 engine/glibc241 提供 libc / 加载器 / libz 等）。
// 做法 A（只当普通工具、给模型用）：全部可执行文件都装——ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add /
// ssh-agent + 2 个脚本（ssh-copy-id / ssh-argv0，经启动器跑不了，只落盘）+ 3 个 helper（lib/openssh/）。
// 17 个库包各取真正的 .so 文件按 NEEDED 名落到 lib/<soname> + copyright；引擎 glibc241 已有的库不收。
// 每个包：{ file, urls, bytes, sha256, pick }——归档池里的路径、一组来源、字节数、sha256（都是 Packages 索引里的值）、取哪些文件。
// 来源顺序：主池 官方 deb.debian.org + 阿里云 / 华为云 / 清华 / 南大 / 腾讯云 + snapshot；安全池 官方 + security.debian.org +
// 阿里云 / 华为云 / 清华 + snapshot。哪个来源下回来的都照样按 bytes / sha256 核对。
//
// 装好之后的布局（files/cli/ssh/）：
//   bin/ssh、bin/scp、bin/sftp、bin/ssh-keygen、bin/ssh-keyscan、bin/ssh-add、bin/ssh-agent、bin/ssh-argv0、bin/ssh-copy-id
//   lib/openssh/{ssh-keysign,ssh-pkcs11-helper,ssh-sk-helper}
//   lib/<NEEDED 名>                  17 个依赖库平铺（含 libcrypto.so.3；glibc241 那套已有的不收）
//   etc/ssh/ssh_config              客户端系统配置（-F /dev/null 可以丢掉它）
//   LICENSES/<包>_copyright          每个被取的包的 copyright 原文
//   SOURCES.txt                      附件的来源说明
//
// 数字怎么来的（生成器从 .deb 里现算，不是估的）：
//   包数 18：openssh-client + 17 个 NEEDED 闭包里的库包；glibc241 已有的 libc / 加载器 / libz 等不取。
//   SSH_DOWNLOAD_BYTES = 5505680    清单里每个包在归档里的字节数之和（Packages 索引的 Size）。
//   SSH_INSTALLED_BYTES = 15933391    从包里取的 48 个文件的字节数（pick 命中的普通文件）；
//     附件 engine/cli/ssh-support/ 只有 SOURCES.txt（21375 字节），装的时候也落进工具目录，不在这两个数里。
//   SSH_INSTALLED_FILES = 48    从包里取的 48 个文件。
//   SSH_PACKAGES_SHA256 = 45b395b589343e84b7562a78ee71851affc95515a63b85babb975af21dfb59cb
//     整组包的指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 R / Octave / PHP 同一个算法；
//     registry 的 sha256 字段拿它当版本标识，不是单个文件的哈希）。
//
// 没验的：电脑上只能做静态核对（包、闭包、ELF 符号版本）；ssh 在手机上起不起得来、密钥认证、known_hosts、传文件、
// 端口转发、git 走 SSH，都要真机验（见 SSH 调研的 06 验证清单）。

export const SSH_OPENSSH_VERSION = "1:10.0p1-7+deb13u4";
// 包文件名是 openssh-client_10.0p1-7+deb13u4，但包里的二进制自报 10.0p2（ssh -V 实测 OpenSSH_10.0p2 Debian-7+deb13u4）；对外显示按二进制自报的写。
export const SSH_VERSION = "10.0p2";
export const SSH_PACKAGES_SHA256 = "45b395b589343e84b7562a78ee71851affc95515a63b85babb975af21dfb59cb";
export const SSH_DOWNLOAD_BYTES = 5505680;
export const SSH_INSTALLED_BYTES = 15933391;
export const SSH_INSTALLED_FILES = 48;

export const SSH_PACKAGES = [
  {
    file: "pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/o/openssh/openssh-client_10.0p1-7+deb13u4_arm64.deb",
      "https://snapshot.debian.org/file/a11a3a99492a69b6cfa862dfb1197334ca08bce3/openssh-client_10.0p1-7+deb13u4_arm64.deb",
    ],
    bytes: 926832,
    sha256: "e900c13c9a5267714fc2c2c1f369fe4a667c7dd4031266b1480250320f0bfcfb",
    pick: [
      { exact: "usr/bin/scp", dest: "bin/scp", mode: 0o755 },
      { exact: "usr/bin/sftp", dest: "bin/sftp", mode: 0o755 },
      { exact: "usr/bin/ssh", dest: "bin/ssh", mode: 0o755 },
      { exact: "usr/bin/ssh-add", dest: "bin/ssh-add", mode: 0o755 },
      { exact: "usr/bin/ssh-agent", dest: "bin/ssh-agent", mode: 0o755 },
      { exact: "usr/bin/ssh-argv0", dest: "bin/ssh-argv0", mode: 0o755 },
      { exact: "usr/bin/ssh-copy-id", dest: "bin/ssh-copy-id", mode: 0o755 },
      { exact: "usr/bin/ssh-keygen", dest: "bin/ssh-keygen", mode: 0o755 },
      { exact: "usr/bin/ssh-keyscan", dest: "bin/ssh-keyscan", mode: 0o755 },
      { exact: "usr/lib/openssh/ssh-keysign", dest: "lib/openssh/ssh-keysign", mode: 0o755 },
      { exact: "usr/lib/openssh/ssh-pkcs11-helper", dest: "lib/openssh/ssh-pkcs11-helper", mode: 0o755 },
      { exact: "usr/lib/openssh/ssh-sk-helper", dest: "lib/openssh/ssh-sk-helper", mode: 0o755 },
      { exact: "etc/ssh/ssh_config", dest: "etc/ssh/ssh_config", mode: 0o644 },
      { exact: "usr/share/doc/openssh-client/copyright", dest: "LICENSES/openssh-client_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libb/libbsd/libbsd0_0.12.2-2_arm64.deb",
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
    file: "pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libc/libcap2/libcap2_2.75-10+deb13u1+b3_arm64.deb",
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
    file: "pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libc/libcbor/libcbor0.10_0.10.2-2_arm64.deb",
      "https://snapshot.debian.org/file/b6fc2eed791c948b334e765a9fcad32e7a116c62/libcbor0.10_0.10.2-2_arm64.deb",
    ],
    bytes: 27372,
    sha256: "5e129095192ff766884e5ed13260644e510d20ed6b4facc47809bf2cb630117d",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libcbor.so.0.10.2", dest: "lib/libcbor.so.0.10", mode: 0o755 },
      { exact: "usr/share/doc/libcbor0.10/copyright", dest: "LICENSES/libcbor0.10_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/e/e2fsprogs/libcom-err2_1.47.2-3+b12_arm64.deb",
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
    file: "pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libe/libedit/libedit2_3.1-20250104-1_arm64.deb",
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
    file: "pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libf/libfido2/libfido2-1_1.15.0-1+b1_arm64.deb",
      "https://snapshot.debian.org/file/4a4636c1cc85f2426b588fb9a0ac77c7daac9b33/libfido2-1_1.15.0-1+b1_arm64.deb",
    ],
    bytes: 74348,
    sha256: "510f81957f2905c57d3d8681c3ed9bf68a17bfb254d721a578c88edd8158477c",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libfido2.so.1.15.0", dest: "lib/libfido2.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libfido2-1/copyright", dest: "LICENSES/libfido2-1_copyright", mode: 0o644 },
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
      "https://mirror.nju.edu.cn/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/k/keyutils/libkeyutils1_1.6.3-6_arm64.deb",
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
    file: "pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libm/libmd/libmd0_1.1.0-2+b1_arm64.deb",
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
    file: "pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/p/pcre2/libpcre2-8-0_10.46-1~deb13u3_arm64.deb",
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
    file: "pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/libs/libselinux/libselinux1_3.8.1-1_arm64.deb",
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
      { exact: "usr/share/doc/libssl3t64/copyright", dest: "LICENSES/libssl3t64_copyright", mode: 0o644 },
    ],
  },
  {
    file: "pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/n/ncurses/libtinfo6_6.5+20250216-2_arm64.deb",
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
    file: "pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
    urls: [
      "https://deb.debian.org/debian/pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.aliyun.com/debian/pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.huaweicloud.com/debian/pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
      "https://mirror.nju.edu.cn/debian/pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
      "https://mirrors.tencent.com/debian/pool/main/s/systemd/libudev1_257.13-1~deb13u1_arm64.deb",
      "https://snapshot.debian.org/file/8cd4ebb59c350a4214d6e45398cbe3b558940ab2/libudev1_257.13-1~deb13u1_arm64.deb",
    ],
    bytes: 144536,
    sha256: "459b1c9c17cc3c586e90d13d2a991715d498c6eed6c046cabf321021167bc380",
    pick: [
      { exact: "usr/lib/aarch64-linux-gnu/libudev.so.1.7.10", dest: "lib/libudev.so.1", mode: 0o755 },
      { exact: "usr/share/doc/libudev1/copyright", dest: "LICENSES/libudev1_copyright", mode: 0o644 },
    ],
  },
];
