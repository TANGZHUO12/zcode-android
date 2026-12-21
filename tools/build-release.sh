#!/bin/bash
# 构建正式签名的 APK，输出到 dist/tuya-zcode-v<版本>.apk。
#   tools/build-release.sh             重新构建 ZCode、打包引擎、编正式包
#   tools/build-release.sh --no-engine 跳过 ZCode 构建与引擎打包
#   tools/build-release.sh --no-engine --diagnostic 诊断包（正式钥匙签、打开调试开关），只给自己排查用；
#                                          内部版本号沿用计数器里现在这一个，不涨号也不写回（测完能把正式包装回去）
# 签名密钥在 ~/.zcode-android/（不放进项目目录）。竖屏版是独立的 App，用的是自己的钥匙（不是方屏版的 ~/.zcode-p26/）。
# 固定用这把钥匙，之后的升级安装才能保留数据：
# 用户直接点新的 APK 就是覆盖更新，登录、设置、任务都还在。这个脚本为此做三件事（用户 2026-12-04 的要求）：
#   1. 内部版本号（系统看不到的那串数字）每次出包都变大，记在 ~/.zcode-android/last-version-code（和方屏版各记各的，两个 App 的版本号互不相干）；
#   2. 出包后核对 APK 的签名指纹和 ~/.zcode-android/release-cert.sha256 里记下的是不是同一个，不一样就把这个包删掉、报错；
#   3. 正式包没有正式签名就构建失败（在 app/build.gradle.kts 里）。
set -eu
source "$(dirname "$0")/env.sh"
# --diagnostic：出「诊断包」（正式钥匙签、打开调试开关），文件名带 -diagnostic，只给自己排查用，不发给用户。
DIAG=()
for arg in "$@"; do [ "$arg" = "--diagnostic" ] && DIAG=(-Pzcode.diagnostic=true); done
cd "$ZCODE_ROOT"
SIGN="$HOME/.zcode-android/signing.env"
if [ ! -f "$SIGN" ]; then echo "缺少签名配置：$SIGN"; exit 1; fi
set -a
# shellcheck disable=SC1090
source "$SIGN"
set +a
if [ "${1:-}" != "--no-engine" ]; then
  node engine/build-engine.mjs
fi
# 自带的 esbuild 程序（Vite、vitest 要用）：文件、钉死的版本和校验值对不上就不出包（见 tools/fetch-esbuild.mjs）。
python3 -I tools/patch-node-global.py --check
node tools/fetch-esbuild.mjs --check
# 内置 YQ 程序（1.7.6，yq 命令的真身 libyq.so，由 tools/build-yq.py 从官方源码按 Android/arm64 重建）：
# 文件、哈希、ELF / 16KB / linker64 / faccessat2 等检查对不上就不出包。
python3 -I tools/build-yq.py --check
# 外置 CLI 工具用的公共 CA 根证书包（engine/cli-certs/cacert.pem）：文件、字节数和 sha256 对不上就不出包。
node tools/fetch-ca-bundle.mjs --check
# 安装库目录的校验清单：目录里每个 .so 都要在清单里、sha256 都对得上，对不上就不出包（见 tools/jni-manifest.py）。
python3 -I tools/jni-manifest.py --check
# CMake 运行时资产（1.7.6）：assets/cmake-runtime.zip 和 .sha256 必须和固定清单/资产源一致、资源/许可齐全。
python3 -I tools/pack-cmake-runtime.py --check
# 固定源码包、补丁、宿主与 Android 产物的复现链也要先通过；--check 不联网、不重建。
bash tools/build-cmake-toolchain.sh --check
# CMake / CTest / Ninja 接线与 shell 参数专项测试（1.7.6）：函数、预算、项目缓存、链接/安装器源码和资产打包。
node tools/test-cmake-tools.mjs
# 我们自己写的十六个原生程序（护栏、启动器、垫片…）：源码改了没重编就不出包（1.6.8 起 --check 会重算源码的哈希；
# 以前只比 .fp 文件和二进制里嵌的指纹串，漏编了它照样报 ok）。
bash tools/build-native.sh --check
# 精简 GDB 18.1（无 Python/Guile）和它的运行数据：产物哈希、ELF、许可、专用沙箱都要和构建脚本一致。
python3 -I tools/build-gdb.py --check
# glibc 2.31 的运行库和加载器：引擎目录里那份校验值对得上、libpthread 的补丁打过、加载段 64KB 对齐，安装库目录里的
# libld231.so 和引擎目录里的是同一份。少了它、或者被换过，CLI 的工具就起不来，对不上就不出包（见 tools/fetch-glibc.py）。
python3 -I tools/fetch-glibc.py --check
# 多套更新的 glibc：每一套的校验值、set_robust_list 的补丁、加载段对齐（libc 和加载器 64KB），以及安装库目录里的
# libld<编号>.so 和 engine/glibc<编号>/ld-2.x.so 是同一份（见 tools/fetch-glibc-sets.py；不带 --set 就把每一套都核）。
python3 -I tools/fetch-glibc-sets.py --check
# glibc / R 头文件（engine/glibc-include/ 两套 tar.xz + engine/cli/r-include/，1.7.4）：产物和 manifest.json /
# SOURCES.txt 对得上、大小写冲突仍按 tar.xz 打包、2.41 的 38 条 aarch64 asm 软链已解引用，对不上就不出包（见 tools/build-glibc-include.py）。
python3 -I tools/build-glibc-include.py --check
# 共用的时区库（engine/zoneinfo/，1.7.2）：每个文件的校验值和 manifest.json 对得上、关键时区在、都是时区文件；
# 声明了 systemTimezone 的工具靠它拿本地时区，缺了那些工具读不到时区（见 tools/build-zoneinfo.py）。
python3 -I tools/build-zoneinfo.py --check
# 外置 SQLLine 的包清单和附件（engine/cli/sqlline-packages.mjs + engine/cli/sqlline-support/）：缓存里的文件和清单、
# 原生库、许可全文的字节数和 sha256 对得上，生成物和生成器现在算出来的一字不差；对不上就不出包（见 tools/build-sqlline-packages.py）。
python3 -I tools/build-sqlline-packages.py --check
# 外置 SSH 的包清单和附件（engine/cli/ssh-packages.mjs + engine/cli/ssh-support/）：缓存里的 18 个 .deb 和清单的字节数、
# sha256 对得上，pick 的文件都在，生成物和生成器现在算出来的一字不差；对不上就不出包（见 tools/build-ssh-packages.py）。
python3 -I tools/build-ssh-packages.py --check
# 1.7.5：OCR 的本地模型与依赖、LaTeX 的宏包和运行时闭包；对不上就不出包。
python3 -I tools/build-ocr-packages.py --check
python3 -I tools/build-latex-packages.py --check
# 外置 Rust 自带的三个包装程序和最小 glibc 链接环境（engine/cli/rust-support/，随引擎包分发）：清单和二进制对得上才出包。
bash tools/rust-support/build.sh --check
# numpy / pandas 依赖的 libgfortran：仓库里那一份是从 GCC 4.9.4 源码重编的 16KB 版（上游原版在 16KB 页的手机上
# 一加载就崩）；被换掉、或者符号少了 openblas 要的，就不出包（见 tools/build-gfortran-wheel.py）。
python3 -I tools/build-gfortran-wheel.py --check
# 给设备用的两份 Python 自检脚本（护栏穿透体检、全量功能自检）自身没坏：拼起来语法对、检查名字不重复。
# 要用构建机那个 3.13（脚本里有 match、类型参数这些语法，系统自带的 3.9 解析不了）。
"${ZCODE_BUILD_PYTHON:-python3}" -I tools/check-selfchecks.py
# 1.7.6 双美术风格：普通页面不能绕过 ArtStyleSpec 直接写死形状、颜色、字体、loading 或涂鸦资源。
python3 -I tools/check-theme-coverage.py
# 内部版本号：今天的日期加两位序号（2026120401），同一天再出一次就加一。只在构建成功之后才记下来。
state="$HOME/.zcode-android/last-version-code"
if [ ${#DIAG[@]} -gt 0 ]; then
  # 诊断包：内部版本号沿用计数器里现在这一个（和手机上的正式包同号，装得上；测完能把正式包装回去），也不写回计数器。
  # 1.6.6 之前这里照旧按日期涨号并写回，测完正式包就装不回去了（版本号比诊断包低）。
  code=$(cat "$state" 2>/dev/null || echo 0)
else
  today=$(date +%Y%m%d)
  last=$(cat "$state" 2>/dev/null || echo 0)
  if [ "${last:0:8}" = "$today" ]; then code=$((last + 1)); else code="${today}01"; fi
fi

cd android
./gradlew :app:assembleRelease --console=plain \
  -Pzcode.versionCode="$code" \
  -Pzcode.signing.storeFile="$ZCODE_SIGNING_STORE_FILE" \
  -Pzcode.signing.storePassword="$ZCODE_SIGNING_STORE_PASSWORD" \
  -Pzcode.signing.keyAlias="$ZCODE_SIGNING_KEY_ALIAS" \
  -Pzcode.signing.keyPassword="$ZCODE_SIGNING_KEY_PASSWORD" ${DIAG[@]+"${DIAG[@]}"}
version=$(sed -nE 's/.*versionName = "([^"]+)".*/\1/p' app/build.gradle.kts | head -1)
mkdir -p ../dist
out="../dist/tuya-zcode-v${version}$([ ${#DIAG[@]} -gt 0 ] && echo -diagnostic || true).apk"
cp app/build/outputs/apk/release/app-release.apk "$out"
# APK 里带的是不是刚打的那份引擎（2026-12-13 踩过：引擎重打之后 Gradle 用了缓存的 assets，装上后 CLI 和媒体服务都不起来；
# 引擎包的拷贝清单是手写的，也漏过文件）。核引擎包的校验值、关键文件、CLI 的原生库、内置技能，对不上就不出包、
# 版本号也不记（见 tools/check-apk-engine.py）。放在记版本号之前：这个包不能用，就不该占一个号。
python3 -I "$ZCODE_ROOT/tools/check-apk-engine.py" "$out"
# 只有正式包才把新的内部版本号记下来。
if [ ${#DIAG[@]} -eq 0 ]; then echo "$code" > "$state"; fi

# 核对签名指纹：从 SDK 的 build-tools 里找 apksigner。
sdk=$(sed -nE 's/^sdk.dir=(.*)/\1/p' local.properties | tr -d '\r')
apksigner=$(ls "$sdk"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)
if [ -z "$apksigner" ]; then echo "找不到 apksigner（$sdk/build-tools），没法核对签名；这个包先不要发出去。"; exit 1; fi
fingerprint=$("$apksigner" verify --print-certs "$out" | grep -m1 -i 'certificate SHA-256 digest' | sed -E 's/.*digest: *//')
pinned="$HOME/.zcode-android/release-cert.sha256"
if [ ! -f "$pinned" ]; then
  echo "$fingerprint" > "$pinned"
  echo "第一次出正式包：已把这把钥匙的签名指纹记在 $pinned"
  echo "请把 ~/.zcode-android/ 里的 zcode-android.keystore 和 signing.env 另存到安全的地方（桌面「zcode-android-签名备份」就是）——钥匙丢了或换了，已经装了旧版的用户就覆盖不了更新。"
fi
if [ -z "$fingerprint" ] || [ "$fingerprint" != "$(cat "$pinned")" ]; then
  rm -f "$out"
  echo "签名指纹和 $pinned 里记下的不一样，已删掉这个包（不是同一把钥匙签的包发出去，用户就装不上覆盖更新）。"; exit 1
fi
# 变量名后面紧跟中文时要加花括号：macOS 自带的旧 bash 会把多字节字符当成变量名的一部分。
echo "已生成 ${out}（内部版本号 ${code}，签名指纹核对通过）"
shasum -a 256 "$out" | sed -E 's|  .*/|  |'
