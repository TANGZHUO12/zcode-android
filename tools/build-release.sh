#!/bin/bash
# 构建正式签名的 APK，输出到 dist/tuya-zcode-v<版本>.apk。
#   tools/build-release.sh             默认正式构建：重新构建 ZCode、打包引擎、编正式包（正式出包一律用这条，不要默认加 --no-engine）
#   tools/build-release.sh --no-engine 仅特殊排障复用路径：跳过 ZCode 构建与引擎重打，但仍强制 check-apk-engine.py
#                                     按当前 engine/ 源码逐字节核新鲜度，且 Poppler/CMake 只跑只读 --check、绝不调写模式；
#                                     七组快速专项硬门与其余出包硬门一个不少。README 由主线单独维护，这里仅说明脚本行为。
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
NO_ENGINE=0
for arg in "$@"; do
  case "$arg" in
    --diagnostic) DIAG=(-Pzcode.diagnostic=true) ;;
    --no-engine) NO_ENGINE=1 ;;
    *) echo "不认识的参数：${arg}（仅支持 --no-engine、--diagnostic）" >&2; exit 1 ;;
  esac
done
cd "$ZCODE_ROOT"
SIGN="$HOME/.zcode-android/signing.env"
if [ ! -f "$SIGN" ]; then echo "缺少签名配置：$SIGN"; exit 1; fi
set -a
# shellcheck disable=SC1090
source "$SIGN"
set +a
if [ "$NO_ENGINE" -eq 0 ]; then
  node engine/build-engine.mjs
fi
# 引擎包硬门（重打或 --no-engine 复用都查，--no-engine 绝不只比旧 zip + 旧 sha）：
# 1) 防呆：无 Pandoc 二进制/.deb/__pycache__，pandoc-support 与本地一致；
# 2) 项目自有源码逐字节新鲜度：engine/ 根级脚本、skills/、cli/（含 cli/skills）、pdb/jdb/gdb/debug 等全部与当前源码一致；
# 3) 关键 ENGINE_FILES 齐全。
python3 -I tools/check-apk-engine.py --check-engine-zip engine/out/engine.zip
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
# 内置 Poppler（受控 bionic pdftotext / pdftoppm / pdfinfo）：engine/out 的确定性重打只发生在上面的完整 build-engine.mjs 里
# （默认写模式先核固定清单 android/prebuilts/poppler-manifest.json，绝不覆写清单）。这里无论是否 --no-engine 都只跑只读 --check，
# 不调用任何写模式或 --update-manifest，保证旧/篡改固定清单与陈旧 engine/out 资产无法混过。
# 随后离线核对固定源码/补丁/许可、ELF(API29/16KB/RELRO/SONAME/RUNPATH)、护栏与安装器接线、安装器 JVM 单测和 wrapper 契约测试；
# 最后把确定性 GPL 对应源码包写到 dist/ 与 APK 同目录交付（不进 APK，不碰版本号或签名）。
# .sha256 边车只在 poppler_source_bundle_gate 这一处统一生成/校验（同一函数 write/check 两模式共用格式与核对逻辑），
# pack-source-bundle.py 只写 tar.gz，不重复写边车、不产生第二套格式。
poppler_source_bundle_gate() {
  python3 -I - "$1" <<'PY'
import hashlib, json, subprocess, sys
from pathlib import Path
mode = sys.argv[1]
root = Path.cwd()
if mode not in ("write", "check"):
    raise SystemExit(f"poppler_source_bundle_gate 未知模式：{mode}")
lock = json.loads((root / "tools/poppler/sources.lock.json").read_text(encoding="utf-8"))
ver = next(e["version"] for e in lock["archives"] if e["id"] == "poppler")
tar = root / "dist" / f"poppler-{ver}-corresponding-source.tar.gz"
side = Path(str(tar) + ".sha256")
if mode == "write":
    subprocess.run([sys.executable, "-I", str(root / "tools/poppler/pack-source-bundle.py")], check=True)
    digest = hashlib.sha256(tar.read_bytes()).hexdigest()
    side.write_text(f"{digest}  {tar.name}\n", encoding="utf-8")
if not tar.is_file() or tar.is_symlink():
    raise SystemExit(f"缺少对应源码包 tar.gz（或是符号链接）：{tar}")
if not side.is_file() or side.is_symlink():
    raise SystemExit(f"缺少对应源码包 .sha256 边车（或是符号链接）：{side}")
lines = [ln for ln in side.read_text(encoding="utf-8").splitlines() if ln.strip()]
if len(lines) != 1:
    raise SystemExit(f".sha256 边车必须恰好一行：{side}")
parts = lines[0].split("  ", 1)
if len(parts) != 2 or parts[1] != tar.name or len(parts[0]) != 64 or any(c not in "0123456789abcdef" for c in parts[0]):
    raise SystemExit(f".sha256 边车格式无效（应为 '<64hex>  {tar.name}'）：{side}")
actual = hashlib.sha256(tar.read_bytes()).hexdigest()
if parts[0] != actual:
    raise SystemExit(f".sha256 边车哈希与 tar.gz 实际字节不一致：{side}")
if mode == "write":
    print(f"GPL 对应源码包与 .sha256 边车已生成并核对：{tar.name} ({actual})")
else:
    subprocess.run([sys.executable, "-I", str(root / "tools/poppler/pack-source-bundle.py"), "--check", "--require-output"], check=True)
    print(f"GPL 对应源码包与 .sha256 边车最终核对通过：{tar.name} ({actual})")
PY
}
python3 -I tools/pack-poppler-runtime.py --check
python3 -I tools/poppler/verify_poppler.py
python3 -I tools/test-poppler-kotlin-jvm.py
python3 -I tools/test-poppler.py
poppler_source_bundle_gate write
# 固定源码包、补丁、宿主与 Android 产物的复现链也要先通过；--check 不联网、不重建。
bash tools/build-cmake-toolchain.sh --check
# CMake / CTest / Ninja 接线与 shell 参数专项测试（1.7.6）：函数、预算、项目缓存、链接/安装器源码和资产打包。
node tools/test-cmake-tools.mjs
# GCC 默认目标 API29、显式 opt-in UBSan trap、CTest SIGTRAP 与链接计划/原生 wrapper/ELF 清单专项；GDB T3 仅离线结构计划核对（真机另验）。
node tools/test-gcc-tools.mjs
node tools/test-sanitizer-trap.mjs
node tools/test-gdb-trap-t3.mjs
# 受控 PDB / JDB：helper 源/副本一致、JAR 重编逐字节一致且为 Java 17 字节码。
# 17 组公共 schema/运行时/路径/MCP/进程组/epoch/桥/服务生命周期/内建 E2E/JDI 门岗与临时目录反例合跑；另跑 Python 桥与三份驱动 worker。
# 不把最关键的 JDI 坏帧/nonce/慢滴灌留在出包脚本之外，--no-engine 复用路径也必须全部通过。
"${ZCODE_BUILD_PYTHON:-python3}" -I -B tools/build-debug-helpers.py --root "$ZCODE_ROOT" --check
node --test --test-timeout=150000 \
  tools/test-pdb.mjs tools/test-jdb.mjs tools/test-android-adapters.mjs \
  tools/test-jdb-guard.mjs tools/test-jdb-gate.mjs tools/test-jdb-lifecycle.mjs tools/test-jdb-tmpdir.mjs tools/test-debug-epoch.mjs \
  tools/test-pdb-bridge.mjs tools/test-pdb-builtin-e2e.mjs tools/test-pdb-server-lifecycle.mjs \
  tools/test-debug-broker.mjs tools/test-debug-session.mjs tools/test-debug-runtime.mjs \
  tools/test-debug-helpers.mjs tools/test-debug-target.mjs tools/test-debug-mcp.mjs
# 受控 JS（1.7.8）：AST/环境/入口/协议状态机与真实 Worker fd3 端到端；普通 Node/npm 不带调试参数。
node --test --test-timeout=180000 \
  tools/test-js-expr.mjs tools/test-js-guard-unit.mjs tools/test-js-entry-verify-unit.mjs \
  tools/test-js-protocol-unit.mjs tools/test-js-e2e.mjs
# 真实主链组合：普通 python-worker.py 与内置 PDB 同场；真实 Gradle 构建 + 项目 gradle-home jar + JDB 断点。
node --test --test-timeout=150000 tools/test-python-run-real-worker.mjs tools/test-jdb-gradle-e2e.mjs
node tools/test-python-bridge.mjs
"${ZCODE_BUILD_PYTHON:-python3}" -I -B tools/test-pdb-driver.py
"${ZCODE_BUILD_PYTHON:-python3}" -I -B tools/test-pdb-worker.py
"${ZCODE_BUILD_PYTHON:-python3}" -I -B tools/test-python-worker.py
"${ZCODE_BUILD_PYTHON:-python3}" -I -B tools/test-python-debug-isolation.py
# 我们自己写的十八个原生程序（护栏、启动器、垫片、Poppler 受控 wrapper、JS 不可 dumpable 加固…）：源码改了没重编就不出包（1.6.8 起 --check 会重算源码的哈希；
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
# 外置 Pandoc 的包清单和附件（engine/cli/pandoc-packages.mjs + engine/cli/pandoc-support/）：缓存里的 7 个 .deb 和清单的字节数、
# sha256 对得上，pick 的文件都在，生成物和生成器现在算出来的一字不差；对不上就不出包（见 tools/build-pandoc-packages.py）。
python3 -I tools/build-pandoc-packages.py --check
# Pandoc 的包清单、support 完整性、181 源码包清单与真实 deb 安装/回滚也不能只靠生成器 --check。
node tools/test-pandoc-packages.mjs
node tools/test-cli-install.mjs
# 项目依赖安装、哈希桶、新旧登记和清理白名单也是 PDB/JDB/外置工具的共同底座，出包前必须跑。
node tools/test-project-deps.mjs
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
# ===== 快速硬门（固定七组离线专项单测）=====
# 只跑这七组快速、确定、不碰设备的测试，与上面的产物/接线出包检查分开，也不冒充全量测试。
# 正式构建和 --no-engine 排障复用都必须全部通过；放在记内部版本号和 Gradle 出包之前，任何一组失败立即中止。
node tools/test-builtin-skills.cjs
node tools/test-cli-skills.mjs
node tools/test-skill-sync-safety.mjs
node --test tools/test-nas-skills.mjs
node --test tools/test-debug-broker.mjs
node tools/test-documents.mjs
node tools/test-cmake-helpers.mjs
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
# GPL 对应源码包 tar.gz 与 .sha256 边车都必须存在、边车与 tar.gz 哈希一致，且 tar.gz 与当前源码/脚本/固定归档
# 重新打包结果逐字节一致（并跑包内独立 wrapper 构建与独立 stage 验证场景实测）。子 shell 内调用上方同一 gate 函数，外层仍在 android/。
( cd "$ZCODE_ROOT" && poppler_source_bundle_gate check )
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
# 只有正式包、且引擎/APK/对应源码/签名指纹全部核对通过后，才把新的内部版本号记下来；失败包不占号。
if [ ${#DIAG[@]} -eq 0 ]; then echo "$code" > "$state"; fi
# 变量名后面紧跟中文时要加花括号：macOS 自带的旧 bash 会把多字节字符当成变量名的一部分。
echo "已生成 ${out}（内部版本号 ${code}，签名指纹核对通过）"
shasum -a 256 "$out" | sed -E 's|  .*/|  |'
