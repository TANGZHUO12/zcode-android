#!/usr/bin/env python3
"""出包前后核对引擎包与 APK 里带的东西是不是当前源码刚打的那一份。对不上就不出包。

    python3 -I tools/check-apk-engine.py [APK 的路径]
    python3 -I tools/check-apk-engine.py --check-engine-zip [engine.zip 路径]

为什么要有这一道（2026-12-13，用户：「要保证其他用户覆盖更新之后不会出这种问题」）：
用户点新的 APK 是覆盖更新，装上之后 App 自己把引擎包解压到 files/engine/<指纹>/ 跑。所以引擎包
必须完整、而且是按当前源码刚打的。以前出过的事：

1. 引擎包的拷贝清单是手写的（engine/build-engine.mjs），漏过文件——引擎启动时 import 失败，被 try/catch
   吃掉，那几个服务静默不启动。用户在平板上看到的是「技能是新的，MCP 还是 5 个，CLI 显示服务没起来」。
2. Gradle 的 assets 有缓存：引擎重打之后，编出来的 APK 里可能还是旧的那份引擎包。
3. --no-engine 只比「旧 zip + 旧 sha」（两者本就配套）：main.mjs / 技能 / helper 改过但没重打，照样放行。

因此本脚本两种模式（完整 APK 与 --check-engine-zip）都强制执行项目自有文件逐字节新鲜度门禁：
  - 直接按当前 engine/ 源码（不经 stage、不靠可被覆写的 sidecar 自证）收集应进包的项目自有文件：
    根级脚本（除 build-engine.mjs）与 skills/、cli/（含 cli/skills）、gdb/、pdb/、jdb/、debug-* 所在目录等；
    逐个核对「源码有 → 包里必须有且 sha256/字节完全相同」「包源码目录里多出源码已删除的文件 → 失败」；
  - 关键 ENGINE_FILES 必须齐全；内置/随行技能文件集合与内容同时被上述逐字节核对覆盖；
  - APK 模式下还核 APK 内 engine.zip 的 sha256 等于 engine/out/engine.sha256，并核 NATIVE_LIBS 每个库都在
    固定路径 lib/arm64-v8a/<名>、本地 android/prebuilts/jniLibs/arm64-v8a/<名> 存在且与 APK 内逐字节一致（缺任一项直接失败）。

「引擎自己的脚本 import 的文件都在拷贝清单里」另由 tools/test-engine-package.mjs 静态查；这里直接按结果逐字节把关。
"""
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_APK = ROOT / "android" / "app" / "build" / "outputs" / "apk" / "release" / "app-release.apk"


def glibc_sets():
    """engine/glibc<编号>/ 里现有的每一套：目录名、编号、加载器文件名（从它自己的 manifest.json 找 ld-*.so）。
    编号表不在这里另抄一份：目录在、manifest 在就算一套。"""
    found = []
    for directory in sorted((ROOT / "engine").glob("glibc[0-9]*")):
        manifest = directory / "manifest.json"
        if not directory.is_dir() or not manifest.is_file():
            continue
        try:
            recorded = json.loads(manifest.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001 —— 读不了的留给 fetch-glibc-sets.py --check 报
            continue
        loaders = sorted(name for name in recorded if name.startswith("ld-") and name.endswith(".so"))
        if loaders:
            found.append({"id": directory.name[len("glibc"):], "dir": directory.name, "loader": loaders[0]})
    return found


SET_DIRS = glibc_sets()
ENGINE_FILES = [
    "main.mjs", "file-guard.cjs", "hardline.cjs", "guard-rules.cjs", "allowlist.mjs", "zcode-config.mjs",
    "media-bridge.mjs", "media-mcp.mjs", "media-paths.mjs", "cli-tools.mjs",
    "cli/state.mjs", "cli/octave-packages.mjs", "cli/install.mjs", "cli/install-job.mjs", "cli/download.mjs", "cli/tar.mjs", "cli/run.mjs",
    "cli/server.mjs", "cli/http.mjs", "cli/agent-server.mjs", "cli/skills.mjs", "cli/workspace.mjs",
    # 1.7.4：统一入口 zc-tool builtin 的规则表（guard-rules.cjs 懒加载它，写 cliPolicy.builtin）。
    "cli/builtin-tools.mjs",
    "cli-certs/cacert.pem",
    "glibc/ld-2.31.so", "glibc/libc.so.6", "glibc/libpthread.so.0",
    # 1.7.2 新加的三个工具的生成物和附件（少了安装就装不出来）、共用的时区库（声明了 systemTimezone 的工具要读）。
    "cli/php-packages.mjs", "cli/php-support/etc/php/conf.d/zz-zcode.ini.tmpl",
    "cli/imagemagick-packages.mjs", "cli/imagemagick-support/etc/ImageMagick-7/policy.xml.tmpl",
    "cli/dotnet-support/SOURCES.txt", "cli/dotnet-home-support/.nuget/NuGet/NuGet.Config",
    "cli/sqlline-packages.mjs", "cli/sqlline-support/SOURCES.txt", "cli/sqlline-support/LICENSES/sqlline-LICENSE",
    # 1.7.4：外置 SSH（OpenSSH 客户端）的包清单、附件和随行技能。
    "cli/ssh-packages.mjs", "cli/ssh-support/SOURCES.txt", "cli/skills/cli-ssh/SKILL.md",
    "cli/skills/cli-php/SKILL.md", "cli/skills/cli-imagemagick/SKILL.md", "cli/skills/cli-dotnet/SKILL.md",
    "cli/skills/cli-sqlline/SKILL.md",
    # 1.7.4：密码箱的网关 / 登记 / stdio 工具服务（模型只有存 / 列 / 删，没有读密码的入口）。
    "vault/protocol.mjs", "vault/gateway.mjs", "vault/server.mjs", "vault/register.mjs", "vault/agent-server.mjs",
    # 1.7.5：项目级依赖环境、旧依赖清理、OCR / LaTeX 载荷、受控 GDB 服务。
    "cli/home-cleanup.mjs", "cli/runtime-launch.mjs",
    "cli/ocr-packages.mjs", "cli/ocr-support/payload.json", "cli/ocr-support/integrity.json", "cli/ocr-support/bin/ocr_main.py", "cli/ocr-support/SOURCES.txt", "cli/skills/cli-ocr/SKILL.md",
    "cli/latex-packages.mjs", "cli/latex-support/bin/latex_main.py", "cli/latex-support/share/latex/deps-manifest.json", "cli/latex-support/SOURCES.txt", "cli/skills/cli-latex/SKILL.md",
    # 1.7.7：外置 Pandoc（通用文档格式转换器）的包清单、附件（给现有 LaTeX 载荷用的 zcode 模板、改过中文字体的 docx 默认样式、许可、来源）和随行技能。
    "cli/pandoc-packages.mjs", "cli/pandoc-support/SOURCES.txt",
    "cli/pandoc-support/usr/share/pandoc/data/templates/zcode.latex", "cli/pandoc-support/usr/share/pandoc/data/docx/word/styles.xml",
    "cli/pandoc-support/LICENSES/GPL-2", "cli/pandoc-support/LICENSES/pandoc-upstream_COPYRIGHT", "cli/skills/cli-pandoc/SKILL.md",
    # cli-pandoc 首次接管同名技能时靠这个标记区分 App 自有副本与用户目录，漏打包会削弱用户内容保护。
    "cli/skills/cli-pandoc/.zcode-builtin-owner",
    "gdb/index.mjs", "gdb/protocol.mjs", "gdb/target.mjs", "gdb/sandbox.mjs", "gdb/mi.mjs", "gdb/session.mjs", "gdb/server.mjs", "gdb/broker.mjs", "gdb/agent-server.mjs", "gdb/register.mjs", "gdb/rules-writer.mjs", "gdb/write-rules.mjs",
    # 受控 PDB / JDB：每会话代理 + :engine broker、双运行时、独立 worker 与受管 helper。
    "python-worker.py", "python-debug-worker.py",
    "debug-runtime.mjs", "debug-mcp.mjs", "debug-session.mjs", "debug-target.mjs", "debug-helpers.mjs", "debug-broker.mjs",
    "pdb/protocol.mjs", "pdb/server.mjs", "pdb/register.mjs", "pdb/bridge-client.mjs", "pdb/runtimes.mjs", "pdb/agent-server.mjs", "pdb/driver.py",
    "jdb/protocol.mjs", "jdb/process.mjs", "jdb/runtimes.mjs", "jdb/server.mjs", "jdb/register.mjs", "jdb/agent-server.mjs", "jdb/jdb.jar",
    "cli/python-support/zcode-debug/driver.py", "cli/jdk-support/zcode-debug/jdb.jar",
    "zoneinfo/manifest.json", "zoneinfo/zone.tab", "zoneinfo/UTC", "zoneinfo/Asia/Shanghai",
    # 1.7.4：外置工具 cc 编纯 C 库用的 glibc 2.31 / 2.41 两套头。大小写冲突（8 对只差大小写的路径）在 macOS 上放不进
    # 普通目录，所以是确定性 tar.xz；关键头在压缩包里，下面 check_header_assets 会打开核对。R 4.5.1 的头是普通目录，
    # 随 cli/ 整目录拷走，另外逐个文件和磁盘上的 engine/cli/r-include/ 对。
    "glibc-include/231.tar.xz", "glibc-include/241.tar.xz", "glibc-include/manifest.json", "glibc-include/SOURCES.txt",
    "cli/r-include/R.h", "cli/r-include/Rinternals.h", "cli/r-include/Rdefines.h",
    "cli/r-include/R_ext/Rdynload.h", "cli/r-include/R_ext/GraphicsEngine.h",
    # protoc 的 shell 函数（1.7.x）：少了它模型命令里就没有 protoc 函数。
    "protoc-tools.mjs",
    # 1.7.6：CMake / CTest / Ninja 的默认 shell 包装与 YQ 技能所有权标记都不能漏。
    "cmake-tools.mjs",
    # 1.7.6：首次接管 yq 技能名时靠它识别本机内置副本，漏打包会削弱旧用户同名内容的保护。
    "skills/yq/.zcode-builtin-owner",
    # 1.7.8：NAS 是条件技能，owner 标记用于只删除 App 自己装的那一份。
    "skills/nas/.zcode-builtin-owner",
]
for _set in SET_DIRS:
    ENGINE_FILES += [f"{_set['dir']}/{_set['loader']}", f"{_set['dir']}/libc.so.6"]
# tools/build-native.sh 编出的全部 18 个自有原生程序（与 build-native.sh 注释清单数量一一对应，缺一不可）。
OWN_NATIVE_LIBS = [
    "libzcguard.so", "libzcrun.so", "libzccc.so", "libzcar.so", "libzcjava.so",
    "libzcpython.so", "libzcgitremote.so", "libzccli.so", "libzctool.so", "libzcguard31.so",
    "libzcshim.so", "libzcgdbfs.so", "libzcwrap.so", "libzcodebuildenv.so", "libzcprojectenv.so",
    "libzcninjawrap.so", "libzcpopplerwrap.so", "libzcjshard.so",
]
_OTHER_NATIVE_LIBS = [
    "libld231.so", *[f"libld{item['id']}.so" for item in SET_DIRS],
    "libprotocbin.so", "libprotoc.so", "libabsl_log_initialize.so", "libprotocgenupb.so", "libprotocgenupbminitable.so", "libprotocgenupbdefs.so",
    "libzcgdb.so",
    # 1.7.6：CMake / CTest / Ninja 真身程序（wrapper 与项目环境入口在 OWN_NATIVE_LIBS）。
    "libzccmake.so", "libzcctest.so", "libzcninja.so",
    # 内置 yq（libyq.so）与内置 Poppler 核心 + 三个真身 PIE 程序。
    "libyq.so",
    "libpoppler.so", "libzcpdftotext.so", "libzcpdftoppm.so", "libzcpdfinfo.so",
]
NATIVE_LIBS = list(dict.fromkeys([*OWN_NATIVE_LIBS, *_OTHER_NATIVE_LIBS]))
GDB_ASSETS = ["gdb/gdb-runtime.tar.xz", "gdb/gdb-version.txt", "gdb/SOURCES.txt", "gdb/gdb-manifest.json"]
CMAKE_RUNTIME_FILES = [
    "share/cmake-4.5/Modules/CMake.cmake",
    "share/zcode-cmake/zcode-toolchain.cmake",
    "share/zcode-cmake/Platform/ZCode.cmake",
    "share/zcode-cmake/ZCodeHelpers.cmake",
    "share/zcode-cmake/android-prefix/include/android/api-level.h",
    "doc/cmake-4.5/LICENSE.rst",
    "doc/ninja-1.13.2/COPYING",
    "doc/ninja-1.13.2/ANDROID-SHELL-PATH.patch",
]
FONT_OFL_APK_FILES = {
    "assets/licenses/LXGWWenKaiGB-OFL.txt": ROOT / "android" / "app" / "src" / "main" / "assets" / "licenses" / "LXGWWenKaiGB-OFL.txt",
    # 字体由 check_art_resources 按资源表逻辑名核对；正式资源优化会缩短 APK 内实际路径。
}
WATERCOLOR_SURFACES = [
    "watercolor_frame_card", "watercolor_frame_card_dark",
    "watercolor_frame_dialog", "watercolor_frame_dialog_dark",
    "watercolor_frame_menu", "watercolor_frame_menu_dark",
    "watercolor_frame_input", "watercolor_frame_input_dark",
    "watercolor_frame_input_focus", "watercolor_frame_input_focus_dark",
    "watercolor_frame_input_error", "watercolor_frame_input_error_dark",
    "watercolor_button_primary", "watercolor_button_primary_dark",
    "watercolor_button_secondary", "watercolor_button_secondary_dark",
    "watercolor_button_danger", "watercolor_button_danger_dark",
    "watercolor_divider", "watercolor_divider_dark",
    "watercolor_accent_blue", "watercolor_accent_green", "watercolor_accent_yellow",
    "watercolor_accent_pink", "watercolor_accent_purple", "watercolor_loading",
]

# 两套 glibc 头在引擎包里是 tar.xz，关键头必须能在包里找到（engine/glibc-include/manifest.json 的 members 里有全部文件）。
HEADER_ARCHIVES = {
    "glibc-include/231.tar.xz": (
        "231",
        (
            "stdio.h", "stdlib.h", "string.h",
            "aarch64-linux-gnu/bits/libc-header-start.h", "aarch64-linux-gnu/bits/types.h",
            "aarch64-linux-gnu/sys/types.h", "aarch64-linux-gnu/gnu/stubs.h",
            "aarch64-linux-gnu/asm/errno.h", "linux/errno.h", "asm-generic/errno.h",
        ),
    ),
    "glibc-include/241.tar.xz": (
        "241",
        (
            "stdio.h", "stdlib.h", "string.h",
            "aarch64-linux-gnu/bits/libc-header-start.h", "aarch64-linux-gnu/bits/types.h",
            "aarch64-linux-gnu/sys/types.h", "aarch64-linux-gnu/gnu/stubs.h",
            "aarch64-linux-gnu/asm/errno.h", "linux/errno.h", "asm-generic/errno.h",
        ),
    ),
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def check_native_libs(apk, names, problems, root: Path = ROOT):
    """核对 NATIVE_LIBS 全部在 APK 固定路径 lib/arm64-v8a/<lib> 且与本地 prebuilts 文件逐字节一致。

    固定路径缺失、重复、本地文件缺失都直接记失败——绝不因为 packaged/local 不在就静默跳过字节核对。
    """
    jni_local = Path(root) / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
    for lib in NATIVE_LIBS:
        packaged = "lib/arm64-v8a/" + lib
        occurrences = sum(1 for n in names if n == packaged)
        if occurrences != 1:
            problems.append(f"APK 安装库固定路径 {packaged} 应当恰好出现一次，实际 {occurrences} 次（缺库或 ABI 路径不对，启动器/CLI 环境起不来）")
            continue
        local = jni_local / lib
        if local.is_symlink() or not local.is_file():
            problems.append(f"本地安装库目录缺少普通文件 {local}，无法核对 {lib}（先构建/准备原生库，不许静默跳过）")
            continue
        if sha256(apk.read(packaged)) != file_sha256(local):
            problems.append(f"APK 里的 {packaged} 和本地 {local.name}（android/prebuilts/jniLibs/arm64-v8a/）逐字节不一致")


# 引擎 zip 中来自 engine/ 源码根但由打包现场生成的文件；其余 engine/ 根文件与源码子目录按源码逐字节核对。
PROJECT_SOURCE_EXCLUDED_DIRS = {"out", ".build", "logs", "node-pty", "patches", ".cache"}
PROJECT_SOURCE_EXCLUDED_FILES = {"build-engine.mjs", ".DS_Store"}
GENERATED_ZIP_ROOT_FILES = {"engine-version.txt"}


def collect_project_source_files(root: Path = ROOT):
    """从当前 engine/ 源码树（不是 stage、不是旧 zip）收集必须 1:1 打进 engine.zip 的项目自有文件。

    返回 (files: {zip_rel: 源文件 Path}, src_dirs: 整目录打包的顶层目录名集合, problems)。
    覆盖根级项目脚本（除 build-engine.mjs）和 skills/、cli/（含 cli/skills）、gdb/、pdb/、jdb/、documents/ 等。
    排除 out/.build/logs 构建产物、patches（只给上游打补丁用）、node-pty（落点在 node_modules 内）、.cache 缓存软链。
    """
    engine_dir = Path(root) / "engine"
    files = {}
    src_dirs = set()
    problems = []
    if not engine_dir.is_dir():
        return files, src_dirs, [f"找不到引擎源码目录 {engine_dir}"]
    for top in sorted(engine_dir.iterdir(), key=lambda p: p.name):
        name = top.name
        if top.is_symlink():
            if name not in PROJECT_SOURCE_EXCLUDED_DIRS:
                problems.append(f"引擎源码顶层有符号链接：{top}（引擎包禁止符号链接）")
            continue
        if top.is_dir():
            if name in PROJECT_SOURCE_EXCLUDED_DIRS:
                continue
            src_dirs.add(name)
            for current, dirs, fnames in os.walk(top, followlinks=False):
                kept_dirs = []
                for d in sorted(dirs):
                    if d == "__pycache__":
                        continue
                    full_d = Path(current) / d
                    if full_d.is_symlink():
                        problems.append(f"引擎源码目录里有目录符号链接：{full_d}")
                    else:
                        kept_dirs.append(d)
                dirs[:] = kept_dirs
                for fname in sorted(fnames):
                    if fname == ".DS_Store" or fname.endswith((".pyc", ".pyo")):
                        continue
                    full = Path(current) / fname
                    if full.is_symlink() or not full.is_file():
                        problems.append(f"引擎源码目录里有符号链接或非普通文件：{full}")
                        continue
                    files[full.relative_to(engine_dir).as_posix()] = full
        elif top.is_file():
            if name in PROJECT_SOURCE_EXCLUDED_FILES or name.endswith((".pyc", ".pyo")):
                continue
            files[name] = top
    return files, src_dirs, problems


def check_engine_required_files(engine, engine_names, problems):
    for name in ENGINE_FILES:
        if name not in engine_names:
            problems.append(f"引擎包里没有 {name}")


def check_engine_source_freshness(engine_bytes, problems, root: Path = ROOT):
    """把 engine.zip 内项目自有文件与当前 engine/ 源码逐字节对比（多、少、改一字节都报）。返回核对文件数。"""
    src_map, src_dirs, src_problems = collect_project_source_files(root)
    problems.extend(src_problems)
    try:
        engine = zipfile.ZipFile(io.BytesIO(engine_bytes))
    except zipfile.BadZipFile:
        return 0
    with engine:
        infos = [info for info in engine.infolist() if not info.is_dir()]
        zip_names = [info.filename for info in infos]
        seen = set()
        for n in zip_names:
            if n in seen:
                problems.append(f"引擎包里有重复条目：{n}")
            seen.add(n)
        for rel, local in sorted(src_map.items()):
            if rel not in seen:
                problems.append(f"引擎包漏发项目自有源码文件 {rel}（engine/ 当前源码有，包里没有；请重跑 node engine/build-engine.mjs）")
                continue
            if sha256(engine.read(rel)) != file_sha256(local):
                problems.append(
                    f"引擎包里的 {rel} 与当前源码逐字节不一致（旧 main/旧技能/旧 helper 漏发：源码已改但引擎包没重打；"
                    "--no-engine 不得复用这种包，请重跑 node engine/build-engine.mjs）"
                )
        for name in sorted(seen):
            top = name.split("/")[0]
            if "/" not in name:
                if name not in src_map and name not in GENERATED_ZIP_ROOT_FILES:
                    problems.append(f"引擎包根目录多出当前源码里不存在的文件 {name}（疑似旧包残留）")
            elif top in src_dirs and name not in src_map:
                problems.append(f"引擎包 {top}/ 下多出当前源码里已不存在/已移走的文件 {name}（旧包残留；请重跑完整引擎打包）")
    return len(src_map)


def check_cmake_runtime_assets(apk, names, problems):
    """核对 APK 里的 CMake 运行时：是刚打的那份，关键资源、许可和工具链源码逐字节一致。"""
    entries = [n for n in names if n.endswith("assets/cmake-runtime.zip") or n == "cmake-runtime.zip"]
    if len(entries) != 1:
        problems.append(f"APK 里应当正好有一份 CMake 运行时（assets/cmake-runtime.zip），现在有 {len(entries)} 份：{entries}")
        return 0
    expected_sha_file = ROOT / "engine" / "out" / "cmake-runtime.sha256"
    expected_zip = ROOT / "engine" / "out" / "cmake-runtime.zip"
    if not expected_sha_file.is_file() or not expected_zip.is_file():
        problems.append(
            f"找不到刚打的 CMake 运行时校验值/包：{expected_zip} / {expected_sha_file}"
            "（先准备 android/prebuilts/cmake 并跑 python3 -I tools/pack-cmake-runtime.py）"
        )
        return 0
    expected = expected_sha_file.read_text(encoding="utf-8").split()[0]
    payload = apk.read(entries[0])
    got = sha256(payload)
    if got != expected:
        problems.append(f"APK 里的 cmake-runtime.zip 不是刚打的那份：APK 里 {got[:16]}…，engine/out 里 {expected[:16]}…")
    if sha256(expected_zip.read_bytes()) != expected:
        problems.append("engine/out/cmake-runtime.zip 和 cmake-runtime.sha256 对不上")
    sha_entries = [n for n in names if n.endswith("assets/cmake-runtime.sha256") or n == "cmake-runtime.sha256"]
    if len(sha_entries) != 1:
        problems.append(f"APK 里应当正好有一份 cmake-runtime.sha256，现在有 {len(sha_entries)} 份：{sha_entries}")
    for n in sha_entries:
        fields = apk.read(n).decode("utf-8", "replace").split()
        if not fields or fields[0] != expected:
            problems.append(f"APK 里的 {n} 和 cmake-runtime.zip 对不上")
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            members = set(archive.namelist())
            for relative in CMAKE_RUNTIME_FILES:
                if relative not in members:
                    problems.append(f"cmake-runtime.zip 里缺少 {relative}")
            if any(name.startswith("bin/") for name in members):
                problems.append("cmake-runtime.zip 里不应带 bin/ 可执行文件（程序在 jniLibs 的 libzccmake.so 等）")
            source_root = ROOT / "android" / "prebuilts" / "cmake"
            for relative in ("share/zcode-cmake/zcode-toolchain.cmake", "share/zcode-cmake/Platform/ZCode.cmake", "share/zcode-cmake/ZCodeHelpers.cmake"):
                local = source_root / relative
                if relative in members and local.is_file() and archive.read(relative) != local.read_bytes():
                    problems.append(f"cmake-runtime.zip 里的 {relative} 和仓库资产源不一致")
            return len(members)
    except zipfile.BadZipFile as error:
        problems.append(f"APK 里的 cmake-runtime.zip 打不开：{error}")
        return 0


def _load_poppler_module(name, path):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def check_poppler_runtime_assets(apk, names, problems):
    """核对 APK 内的 Poppler runtime zip/.sha256/manifest、许可镜像和 5 个 Poppler ELF。"""
    sys.path.insert(0, str(ROOT / "tools" / "poppler"))
    import elf_check  # noqa: E402

    pack_mod = _load_poppler_module("pack_poppler_runtime_for_apk", ROOT / "tools" / "pack-poppler-runtime.py")
    verify_mod = _load_poppler_module("verify_poppler_for_apk", ROOT / "tools" / "poppler" / "verify_poppler.py")

    out = ROOT / "engine" / "out"
    expected_zip = out / "poppler-runtime.zip"
    expected_sha = out / "poppler-runtime.sha256"
    expected_manifest = out / "poppler-runtime.manifest.json"
    for local in (expected_zip, expected_sha, expected_manifest):
        if not local.is_file():
            problems.append(f"本地缺少 {local}（先跑 python3 -I tools/pack-poppler-runtime.py）")
            return 0

    def one_asset(name):
        found = [n for n in names if n.endswith("assets/" + name) or n == name]
        if len(found) != 1:
            problems.append(f"APK 里应当正好有一份 {name}，实际 {len(found)} 份：{found}")
            return None
        return found[0]

    zip_entry = one_asset("poppler-runtime.zip")
    sha_entry = one_asset("poppler-runtime.sha256")
    manifest_entry = one_asset("poppler-runtime.manifest.json")
    local_sha_text = expected_sha.read_text(encoding="utf-8")
    expected_digest = local_sha_text.split()[0]
    local_manifest_bytes = expected_manifest.read_bytes()
    manifest_count = 0

    if zip_entry is not None:
        payload = apk.read(zip_entry)
        if sha256(payload) != expected_digest:
            problems.append("APK 内 poppler-runtime.zip 不是 engine/out 刚打的那份")
        if payload != expected_zip.read_bytes():
            problems.append("APK 内 poppler-runtime.zip 字节与 engine/out 不一致")
        if sha_entry is not None and apk.read(sha_entry).decode("utf-8", "replace") != local_sha_text:
            problems.append("APK 内 poppler-runtime.sha256 与 engine/out 不一致")
        if manifest_entry is not None and apk.read(manifest_entry) != local_manifest_bytes:
            problems.append("APK 内 poppler-runtime.manifest.json 与 engine/out 不一致")
        try:
            manifest_obj = json.loads(local_manifest_bytes.decode("utf-8"))
            problems.extend(pack_mod.verify_zip_payload(payload, manifest_obj))
            with zipfile.ZipFile(io.BytesIO(payload)) as bundle:
                members = bundle.namelist()
                manifest_count = len(members)
                if any(n.startswith("bin/") or n.endswith(".so") for n in members):
                    problems.append("poppler-runtime.zip 里不允许带 bin/ 或可执行 .so（程序必须在 jniLibs）")
            for required in (
                "etc/fonts.conf", "share/poppler/cMap/Adobe-GB1/Adobe-GB1-0",
                "licenses/poppler/COPYING", "licenses/poppler/COPYING3",
                "licenses/poppler-data/COPYING.adobe", "licenses/poppler-data/COPYING.gpl2",
                "licenses/SOURCES.txt", "licenses/NOTICE.txt",
            ):
                if required not in manifest_obj.get("files", {}):
                    problems.append(f"poppler-runtime.manifest.json 缺必需条目 {required}")
        except Exception as error:  # noqa: BLE001
            problems.append(f"APK 内 Poppler runtime 校验异常：{error}")

    # Top-level APK license mirror (assets/licenses/poppler/**) byte-identical to tracked mirror.
    mirror_root = ROOT / "android" / "app" / "src" / "main" / "assets" / "licenses" / "poppler"
    expected_mirror = {
        "assets/licenses/poppler/" + p.relative_to(mirror_root).as_posix(): p
        for p in mirror_root.rglob("*") if p.is_file()
    } if mirror_root.is_dir() else {}
    packaged_mirror = {n for n in names if n.startswith("assets/licenses/poppler/") and not n.endswith("/")}
    for missing in sorted(set(expected_mirror) - packaged_mirror):
        problems.append(f"APK 缺少 Poppler 许可文件 {missing}")
    for extra in sorted(packaged_mirror - set(expected_mirror)):
        problems.append(f"APK 内多出不在许可镜像里的 Poppler 文件 {extra}")
    for entry_name, local_path in expected_mirror.items():
        if entry_name in packaged_mirror and sha256(apk.read(entry_name)) != sha256(local_path.read_bytes()):
            problems.append(f"APK 内 {entry_name} 与本地许可字节不一致")

    # ELF checks on the ACTUAL APK-packaged lib/arm64-v8a files (not only on local disk).
    elf_names = ["libpoppler.so", "libzcpdftotext.so", "libzcpdftoppm.so", "libzcpdfinfo.so", "libzcpopplerwrap.so", "libc++_shared.so"]
    tmp_base = ROOT / ".build"
    tmp_base.mkdir(parents=True, exist_ok=True)
    import tempfile
    tmp = Path(tempfile.mkdtemp(prefix="poppler-apk-elf-", dir=str(tmp_base))).resolve()
    try:
        jni = tmp / "jni"
        jni.mkdir()
        lib_dir = tmp / "lib"
        lib_dir.mkdir()
        for name in elf_names:
            apk_name = "lib/arm64-v8a/" + name
            if apk_name not in names:
                problems.append(f"APK 缺 ELF {apk_name}")
                continue
            data = apk.read(apk_name)
            (jni / name).write_bytes(data)
            (lib_dir / name).write_bytes(data)
        sysroot29 = verify_mod.find_sysroot29(None)
        # Wrapper must not NEED libpoppler and must not contain test-only backdoor strings (checked in elf_check).
        # check_poppler_elfs iterates *.so-like names in jni; pass a dir containing only the 5 Poppler ELFs.
        for extra_name in ("libc++_shared.so",):
            p = jni / extra_name
            if p.exists():
                p.unlink()
        problems.extend(elf_check.check_poppler_elfs(jni, lib_dir / "libc++_shared.so", sysroot29))
    finally:
        import shutil as _shutil
        _shutil.rmtree(str(tmp), ignore_errors=True)
    return manifest_count


def check_header_assets(engine, engine_names, problems):
    """核 glibc 两套头的 tar.xz（和 manifest.json 对得上、关键头在）和 R 头的 cli/r-include/（和磁盘逐个对得上）。
    返回 (R 头文件数, {编号: glibc 头文件数})。找不到的归档由 ENGINE_FILES 报，这里不重复报缺文件。"""
    manifest = None
    manifest_name = "glibc-include/manifest.json"
    if manifest_name in engine_names:
        try:
            manifest = json.loads(engine.read(manifest_name).decode("utf-8"))
        except Exception as error:  # noqa: BLE001
            problems.append(f"引擎包里的 {manifest_name} 读不懂：{error}")
    glibc_counts = {}
    for name, (suite_id, required) in HEADER_ARCHIVES.items():
        if name not in engine_names:
            continue
        data = engine.read(name)
        recorded = (manifest or {}).get("suites", {}).get(suite_id)
        if not isinstance(recorded, dict):
            problems.append(f"引擎包里的 {manifest_name} 没有 {suite_id} 这套头")
            continue
        if sha256(data) != recorded.get("archive_sha256"):
            problems.append(f"引擎包里的 {name} 和 manifest.json 里记的 sha256 对不上（包里的头被换过？）")
        try:
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:xz") as archive:
                files = {}
                for member in archive.getmembers():
                    if member.isfile():
                        files[member.name] = archive.extractfile(member).read()
        except Exception as error:  # noqa: BLE001
            problems.append(f"引擎包里的 {name} 解不开：{error}")
            continue
        if len(files) != recorded.get("file_count"):
            problems.append(f"引擎包里的 {name} 有 {len(files)} 个文件，manifest.json 记的是 {recorded.get('file_count')} 个")
        if sum(len(content) for content in files.values()) != recorded.get("bytes"):
            problems.append(f"引擎包里的 {name} 的文件总字节数和 manifest.json 对不上")
        for rel in required:
            if rel not in files:
                problems.append(f"引擎包里的 {name} 缺关键头 {rel}")
        glibc_counts[suite_id] = len(files)
    r_prefix = "cli/r-include/"
    r_in_zip = {n[len(r_prefix):] for n in engine_names if n.startswith(r_prefix) and not n.endswith("/")}
    r_root = ROOT / "engine" / "cli" / "r-include"
    r_on_disk = {p.relative_to(r_root).as_posix() for p in r_root.rglob("*") if p.is_file()} if r_root.is_dir() else set()
    for name in sorted(r_on_disk - r_in_zip):
        problems.append(f"引擎包里少了 R 头文件 {name}（engine/cli/r-include 下有）")
    for name in sorted(r_in_zip - r_on_disk):
        problems.append(f"引擎包里多出 R 头文件 {name}（engine/cli/r-include 下没有）")
    return len(r_in_zip), glibc_counts


def check_art_resources(apk, problems):
    """经 aapt2 资源表核对涂鸦/水彩两套图标、新国风体两种字重和水彩 26 个表面，并断言 ukiyoe 资源为 0。

    不依赖 APK 短文件名（正式资源优化会缩短路径），所有资源经资源表逻辑名定位后逐字节比 sha256。
    返回 (doodle_icons, watercolor_icons, ukiyoe_icons, watercolor_surfaces)。
    """
    properties = ROOT / "android" / "local.properties"
    sdk = None
    if properties.is_file():
        for line in properties.read_text(encoding="utf-8").splitlines():
            if line.startswith("sdk.dir="):
                sdk = Path(line.split("=", 1)[1].strip())
                break
    candidates = [] if sdk is None else list((sdk / "build-tools").glob("*/aapt2"))
    if not candidates:
        problems.append("找不到 SDK build-tools 里的 aapt2，无法核对涂鸦/水彩美术资源的名称和密度")
        return 0, 0, 0, 0
    aapt2 = sorted(candidates, key=lambda p: tuple(int(part) for part in p.parent.name.split(".")))[-1]
    try:
        result = subprocess.run(
            [str(aapt2), "dump", "resources", str(apk.filename)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60,
        )
    except Exception as error:  # noqa: BLE001
        problems.append(f"aapt2 读取 APK 资源表失败：{error}")
        return 0, 0, 0, 0
    if result.returncode != 0:
        problems.append(f"aapt2 读取 APK 资源表失败：{result.stderr[-1000:]}")
        return 0, 0, 0, 0

    entries = {}
    current = None
    resource_pattern = re.compile(r"^\s*resource\s+0x[0-9a-f]+\s+(drawable/(?:ukiyoe|doodle|watercolor)_\S+|font/zcode_guofeng_(?:regular|medium))\s*$")
    file_pattern = re.compile(r"^\s*\((xhdpi|xxhdpi|xxxhdpi|nodpi)?\)\s+\(file\)\s+(\S+)\s*$")
    for line in result.stdout.splitlines():
        if re.match(r"^\s*resource\s+0x[0-9a-f]+\s+", line):
            resource = resource_pattern.match(line)
            current = resource.group(1) if resource else None
            continue
        file_entry = file_pattern.match(line)
        if current and file_entry:
            density, packaged = file_entry.groups()
            entries[(current, density or "default")] = packaged

    resource_root = ROOT / "android" / "app" / "src" / "main" / "res"
    surface_logical_names = {f"drawable/{name}" for name in WATERCOLOR_SURFACES}

    # 显式断言 ukiyoe 退役资源为 0：APK 资源表、APK zip 条目、本地 res 三处都必须是 0。
    ukiyoe_table_count = len([key for key in entries if key[0].startswith("drawable/ukiyoe_")])
    ukiyoe_zip_entries = [n for n in apk.namelist() if "ukiyoe_" in n]
    local_ukiyoe = sorted(resource_root.glob("drawable-*/ukiyoe_*.webp"))
    if ukiyoe_table_count != 0:
        problems.append(f"APK 资源表仍含 {ukiyoe_table_count} 个 ukiyoe_* 资源（要求为 0）")
    if ukiyoe_zip_entries:
        problems.append(f"APK zip 仍含 {len(ukiyoe_zip_entries)} 个文件名带 ukiyoe_ 的条目（要求为 0）：{ukiyoe_zip_entries[:5]}")
    if local_ukiyoe:
        problems.append(f"本地 res 仍含 {len(local_ukiyoe)} 个 ukiyoe_* 文件（要求为 0）")

    counts = []
    for prefix in ("doodle", "watercolor"):
        expected = []
        for density in ("xhdpi", "xxhdpi", "xxxhdpi"):
            directory = resource_root / f"drawable-{density}"
            expected.extend((path, density) for path in directory.glob(f"{prefix}_*.webp"))
        count = len([
            key for key in entries
            if key[0].startswith("drawable/" + prefix + "_")
            and (prefix != "watercolor" or key[0] not in surface_logical_names)
        ])
        counts.append(count)
        if len(expected) != 153 or count != 153:
            problems.append(f"{prefix} 应有 153 个图标资源（51×3），本地 / APK 资源表分别是 {len(expected)} / {count}")
        for local, density in expected:
            logical = "drawable/" + local.name.removesuffix(".webp")
            packaged = entries.get((logical, density))
            if packaged is None:
                problems.append(f"APK 资源表缺少 {logical} 的 {density} 资源")
            elif sha256(apk.read(packaged)) != sha256(local.read_bytes()):
                problems.append(f"APK 里的 {logical}（{density}）与本地资源字节不一致")

    surface_count = 0
    nodpi = resource_root / "drawable-nodpi"
    for name in WATERCOLOR_SURFACES:
        logical = f"drawable/{name}"
        local = nodpi / f"{name}.webp"
        packaged = entries.get((logical, "nodpi"), entries.get((logical, "default")))
        if packaged is not None:
            surface_count += 1
        if not local.is_file():
            problems.append(f"本地缺少水彩表面 {local}")
        elif packaged is None:
            problems.append(f"APK 资源表缺少水彩表面 {logical} 的 nodpi 资源")
        elif sha256(apk.read(packaged)) != sha256(local.read_bytes()):
            problems.append(f"APK 里的水彩表面 {logical} 与本地资源字节不一致")

    for weight in ("regular", "medium"):
        logical = f"font/zcode_guofeng_{weight}"
        local = resource_root / "font" / f"zcode_guofeng_{weight}.ttf"
        packaged = entries.get((logical, "default"))
        if not local.is_file():
            problems.append(f"本地缺少独立新国风体字体 {logical}")
        elif packaged is None:
            problems.append(f"APK 资源表缺少独立新国风体字体 {logical}")
        elif sha256(apk.read(packaged)) != sha256(local.read_bytes()):
            problems.append(f"APK 里的独立新国风体字体 {logical} 与本地字体字节不一致")
    return (counts[0], counts[1], ukiyoe_table_count, surface_count)


PANDOC_UNIT_MARKER = b"pandoc-3.1.11.1-74KDmySQTlhLhFyCT0PheZ"
MAX_SUPPORT_FILE_BYTES = 2 * 1024 * 1024
MAX_SUPPORT_TOTAL_BYTES = 8 * 1024 * 1024


def _stream_contains(zf, info, needle):
    """流式在 zip 条目里找标记字节（4 MiB 一块、块间重叠 64 字节防跨块漏掉），不把上百 MB 的文件整个读进内存。"""
    overlap = b""
    with zf.open(info) as handle:
        while True:
            chunk = handle.read(4 * 1024 * 1024)
            if not chunk:
                return False
            data = overlap + chunk
            if needle in data:
                return True
            overlap = data[-64:]


def _walk_disk_files(root):
    result = {}
    if not root.is_dir():
        return result
    for path in sorted(root.rglob("*")):
        if path.is_file() and not path.is_symlink():
            result[path.relative_to(root).as_posix()] = path
    return result


def check_engine_zip_hygiene(engine_bytes, problems):
    """对 engine.zip 本身做出包防呆（APK 检查和 --check-engine-zip 模式共用）：
    1. 任何位置不得有 __pycache__ / .pyc / .pyo、不得有 .deb 安装包；
    2. 不得有 pandoc 可执行文件（usr/bin/pandoc、bin/pandoc 等），≥50 MiB 的大文件里也不得含 Pandoc 二进制的单元标识（防改名混包）；
    3. cli/pandoc-support/ 只能是文本附件（非 ELF、非 .so、单文件 ≤2 MiB、总量 ≤8 MiB），且文件集合与 sha256 和本地
       engine/cli/pandoc-support/ 逐个一致（多、少、改一字节都报）；cli/pandoc-packages.mjs 也要与本地一致。
    返回包内 pandoc-support 文件数。"""
    try:
        engine = zipfile.ZipFile(io.BytesIO(engine_bytes))
    except zipfile.BadZipFile:
        problems.append("assets/engine.zip 不是合法的 zip 文件")
        return 0
    local_support = _walk_disk_files(ROOT / "engine" / "cli" / "pandoc-support")
    support_in_zip = {}
    support_total = 0
    support_files = 0
    local_manifest = ROOT / "engine" / "cli" / "pandoc-packages.mjs"
    with engine:
        for info in engine.infolist():
            if info.is_dir():
                continue
            name = info.filename
            parts = name.split("/")
            if "__pycache__" in parts or name.endswith((".pyc", ".pyo")):
                problems.append(f"引擎包里有 Python 字节码缓存 / __pycache__：{name}")
            if name.endswith(".deb"):
                problems.append(f"引擎包里不该带 .deb 安装包：{name}")
            if name.endswith("/bin/pandoc") or parts[-1] == "pandoc":
                problems.append(f"引擎包里发现 pandoc 可执行文件（213MB 外置二进制不得打入安装包）：{name}")
            if name.startswith("cli/pandoc-support/"):
                rel = name[len("cli/pandoc-support/"):]
                support_files += 1
                support_total += info.file_size
                if info.file_size > MAX_SUPPORT_FILE_BYTES:
                    problems.append(f"pandoc-support 单个附件超 2 MiB（疑似二进制载荷）：{name}（{info.file_size} 字节）")
                else:
                    data = engine.read(info)
                    if data[:4] == b"\x7fELF":
                        problems.append(f"pandoc-support 附件是 ELF 二进制（附件只许是文本）：{name}")
                    if parts[-1].endswith(".so") or ".so." in parts[-1]:
                        problems.append(f"pandoc-support 附件是共享库文件：{name}")
                    support_in_zip[rel] = sha256(data)
            if info.file_size >= 50 * 1024 * 1024 and _stream_contains(engine, info, PANDOC_UNIT_MARKER):
                problems.append(f"引擎包内大文件含 Pandoc 二进制单元标识（疑似 pandoc 主二进制混包）：{name}（{info.file_size} 字节）")
            if name == "cli/pandoc-packages.mjs" and local_manifest.is_file():
                if sha256(engine.read(info)) != sha256(local_manifest.read_bytes()):
                    problems.append("引擎包里的 cli/pandoc-packages.mjs 和本地磁盘上的不一致（引擎重打前改过清单？）")
    if support_total > MAX_SUPPORT_TOTAL_BYTES:
        problems.append(f"pandoc-support 附件总字节数超 8 MiB（{support_total} 字节），疑似混入外置二进制载荷")
    for rel in sorted(set(local_support) - set(support_in_zip)):
        problems.append(f"引擎包里少了 pandoc-support 附件 {rel}")
    for rel in sorted(set(support_in_zip) - set(local_support)):
        problems.append(f"引擎包里多出 pandoc-support 附件 {rel}（不在本地 engine/cli/pandoc-support 里）")
    for rel in sorted(set(support_in_zip) & set(local_support)):
        if support_in_zip[rel] != sha256(local_support[rel].read_bytes()):
            problems.append(f"引擎包里的 pandoc-support/{rel} 与本地磁盘上的字节不一致")
    return support_files


def check_apk_hygiene(apk, problems):
    """APK 整包层面的防呆（engine.zip 内部由 check_engine_zip_hygiene 查；这里查 APK 散文件和其它嵌套 zip）：
    __pycache__/.pyc/.pyo、pandoc 二进制 / pandoc 的 .deb / libpandoc*.so，以及 ≥50 MiB 条目里的 Pandoc 二进制单元标识。"""
    for info in apk.infolist():
        if info.is_dir():
            continue
        name = info.filename
        parts = name.split("/")
        if "__pycache__" in parts or name.endswith((".pyc", ".pyo")):
            problems.append(f"APK 里有 Python 字节码缓存 / __pycache__：{name}")
        base = parts[-1]
        if name.endswith("/bin/pandoc") or base == "pandoc":
            problems.append(f"APK 里发现 pandoc 可执行文件：{name}")
        lower_base = base.lower()
        if lower_base.startswith("libpandoc") or (lower_base.startswith("pandoc") and lower_base.endswith(".deb")):
            problems.append(f"APK 里发现 pandoc 的二进制包 / 原生库文件：{name}")
        if name.endswith(".zip") and name not in ("assets/engine.zip", "engine.zip") and info.file_size <= 200 * 1024 * 1024:
            # 其它随包 zip（cmake-runtime / protoc-include 等）也不许把 __pycache__ / pyc / pandoc 带进来。
            try:
                with zipfile.ZipFile(io.BytesIO(apk.read(info))) as nested:
                    for sub in nested.infolist():
                        if sub.is_dir():
                            continue
                        sp = sub.filename
                        sbase = sp.rsplit("/", 1)[-1]
                        if "__pycache__" in sp.split("/") or sp.endswith((".pyc", ".pyo")):
                            problems.append(f"APK 内嵌压缩包 {name} 里含 __pycache__ / .pyc：{sp}")
                        if sp.endswith("/bin/pandoc") or sbase == "pandoc":
                            problems.append(f"APK 内嵌压缩包 {name} 里含 pandoc 可执行文件：{sp}")
            except zipfile.BadZipFile:
                problems.append(f"APK 里的 {name} 后缀是 .zip 但不是合法 zip")
        if info.file_size >= 50 * 1024 * 1024 and _stream_contains(apk, info, PANDOC_UNIT_MARKER):
            problems.append(f"APK 内大文件含 Pandoc 二进制单元标识（疑似 213MB pandoc 二进制被塞进了 APK）：{name}（{info.file_size} 字节）")


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "--check-engine-zip":
        zip_path = Path(sys.argv[2]) if len(sys.argv) >= 3 else ROOT / "engine" / "out" / "engine.zip"
        if not zip_path.is_file():
            print(f"找不到引擎包：{zip_path}", file=sys.stderr)
            return 1
        problems = []
        engine_bytes = zip_path.read_bytes()
        support_count = check_engine_zip_hygiene(engine_bytes, problems)
        with zipfile.ZipFile(io.BytesIO(engine_bytes)) as engine:
            check_engine_required_files(engine, set(engine.namelist()), problems)
        src_count = check_engine_source_freshness(engine_bytes, problems)
        if problems:
            print("引擎包检查不通过（防呆或项目自有源码逐字节新鲜度）：", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            return 1
        print(f"ok：引擎包 {zip_path.name} 通过防呆与源码新鲜度检查（无 __pycache__/pyc/.deb/pandoc 二进制；"
              f"pandoc-support {support_count} 个附件一致；项目自有源码 {src_count} 个文件与当前 engine/ 源码逐字节一致）")
        return 0

    apk_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_APK
    problems = []
    if not apk_path.is_file():
        print(f"找不到 APK：{apk_path}", file=sys.stderr)
        return 1
    expected_file = ROOT / "engine" / "out" / "engine.sha256"
    if not expected_file.is_file():
        print(f"找不到刚打的引擎包的校验值：{expected_file}（先跑 node engine/build-engine.mjs）", file=sys.stderr)
        return 1
    expected = expected_file.read_text(encoding="utf-8").split()[0]

    with zipfile.ZipFile(apk_path) as apk:
        names = apk.namelist()
        host_cmake_assets = [n for n in names if n == "assets/host-cmake" or n.startswith("assets/host-cmake/")]
        if host_cmake_assets:
            problems.append(
                f"APK 里不应带宿主 CMake 工具（assets/host-cmake/** 有 {len(host_cmake_assets)} 个条目；"
                "宿主产物应在 engine/.cache/host-cmake，不入 assets）"
            )
        engine_entries = [n for n in names if n.endswith("assets/engine.zip") or n == "engine.zip"]
        if len(engine_entries) != 1:
            print(f"APK 里应当正好有一份引擎包，现在有 {len(engine_entries)} 份：{engine_entries}", file=sys.stderr)
            return 1
        engine_bytes = apk.read(engine_entries[0])
        got = sha256(engine_bytes)
        if got != expected:
            problems.append(f"APK 里的引擎包不是刚打的那份：APK 里是 {got[:16]}…，engine/out 里是 {expected[:16]}…"
                            "（Gradle 用了缓存的 assets，或者 APK 是引擎重打之前编的）")
        for n in names:
            if n.endswith("engine.sha256") and apk.read(n).decode("utf-8", "replace").split()[0] != expected:
                problems.append(f"APK 里的 {n} 和引擎包对不上")
        # NATIVE_LIBS（含全部 18 个 build-native.sh 自有 .so）必须在固定路径且本地文件存在、逐字节一致。
        check_native_libs(apk, names, problems)
        # protoc 的标准 .proto 库（1.7.x）：assets 里的 protoc-include.zip，要和刚打的那份对得上。
        protoc_assets = [n for n in names if n.endswith("assets/protoc-include.zip") or n == "protoc-include.zip"]
        if len(protoc_assets) != 1:
            problems.append(f"APK 里应当正好有一份标准 .proto 库（assets/protoc-include.zip），现在有 {len(protoc_assets)} 份：{protoc_assets}")
        else:
            include_sha_file = ROOT / "engine" / "out" / "protoc-include.sha256"
            if not include_sha_file.is_file():
                problems.append(f"找不到刚打的标准 .proto 库校验值：{include_sha_file}（先跑 python3 -I tools/fetch-build-tools.py）")
            else:
                expected_include = include_sha_file.read_text(encoding="utf-8").split()[0]
                got_include = sha256(apk.read(protoc_assets[0]))
                if got_include != expected_include:
                    problems.append(f"APK 里的标准 .proto 库不是刚打的那份：APK 里是 {got_include[:16]}…，engine/out 里是 {expected_include[:16]}…")

        # 1.7.6：CMake 运行时资产（资源、工具链配置、许可）要和刚打的那份逐字节一致。
        cmake_runtime_members = check_cmake_runtime_assets(apk, names, problems)
        # 内置 Poppler：runtime zip / sha256 / manifest / 许可镜像 / 5 个 ELF 全部核对。
        poppler_runtime_members = check_poppler_runtime_assets(apk, names, problems)

        # 1.7.5：GDB 运行数据、来源和全部许可清单都要是刚打的那份，不能只核 native .so。
        gdb_local_root = ROOT / "android" / "app" / "src" / "main" / "assets" / "gdb"
        for relative in GDB_ASSETS:
            if not (gdb_local_root / relative.removeprefix("gdb/")).is_file():
                problems.append(f"找不到本地的 {relative}（先跑 python3 -I tools/build-gdb.py）")
        for local in sorted(gdb_local_root.rglob("*")):
            if not local.is_file():
                continue
            relative = local.relative_to(gdb_local_root).as_posix()
            asset_name = "assets/gdb/" + relative
            if asset_name not in names:
                problems.append(f"APK 里没有 {asset_name}（GDB 运行数据 / 许可不完整）")
            elif sha256(apk.read(asset_name)) != sha256(local.read_bytes()):
                problems.append(f"APK 里的 {asset_name} 和本地刚打的那份对不上")

        # 独立的新国风体字体许可（OFL）随 APK 分发（字体保留，国风皮肤已移除；两种字重由 check_art_resources 核对）。
        for asset_name, local in FONT_OFL_APK_FILES.items():
            if not local.is_file():
                problems.append(f"找不到本地的新国风体许可资产 {local}")
            elif asset_name not in names:
                problems.append(f"APK 里没有 {asset_name}（新国风体字体许可不完整）")
            elif sha256(apk.read(asset_name)) != sha256(local.read_bytes()):
                problems.append(f"APK 里的 {asset_name} 和本地新国风体许可资产对不上")
        # YQ 的 MIT、Go 依赖许可和来源记录必须实际随 APK 分发，而不是只留在开发目录。
        yq_root = ROOT / "android" / "app" / "src" / "main" / "assets" / "licenses" / "yq"
        yq_expected = {
            "assets/licenses/yq/" + path.relative_to(yq_root).as_posix(): path
            for path in yq_root.rglob("*") if path.is_file()
        } if yq_root.is_dir() else {}
        yq_packaged = {n for n in names if n.startswith("assets/licenses/yq/") and not n.endswith("/")}
        for name in sorted(set(yq_expected) - yq_packaged):
            problems.append(f"APK 里没有 {name}（YQ 许可 / 来源记录不完整）")
        for name in sorted(yq_packaged - set(yq_expected)):
            problems.append(f"APK 里的 {name} 不在当前 YQ 许可资产源里")
        for name, local in yq_expected.items():
            if name in yq_packaged and sha256(apk.read(name)) != sha256(local.read_bytes()):
                problems.append(f"APK 里的 {name} 与当前 YQ 许可资产不一致")
        yq_asset_count = len(set(yq_expected) & yq_packaged)

        doodle_icons, watercolor_icons, ukiyoe_icons, watercolor_surfaces = check_art_resources(apk, problems)
        check_apk_hygiene(apk, problems)

        with zipfile.ZipFile(io.BytesIO(engine_bytes)) as engine:
            engine_names = set(engine.namelist())
            check_engine_required_files(engine, engine_names, problems)
            check_engine_zip_hygiene(engine_bytes, problems)
            r_headers, glibc_header_counts = check_header_assets(engine, engine_names, problems)
            in_zip = {n.split("/")[1] for n in engine_names if n.startswith("skills/") and n.count("/") == 2 and n.endswith("/SKILL.md")}
            on_disk = {p.parent.name for p in (ROOT / "engine" / "skills").glob("*/SKILL.md")}
            for name in sorted(on_disk - in_zip):
                problems.append(f"引擎包里少了内置技能 {name}")
            for name in sorted(in_zip - on_disk):
                problems.append(f"引擎包里多出内置技能 {name}（engine/skills 下已经没有它了）")
            skills = len(on_disk & in_zip)
            # 外置工具的随行技能（engine/cli/skills/）：引擎包里要和磁盘上逐个对得上。
            cli_in_zip = {n.split("/")[2] for n in engine_names if n.startswith("cli/skills/") and n.count("/") == 3 and n.endswith("/SKILL.md")}
            cli_on_disk = {p.parent.name for p in (ROOT / "engine" / "cli" / "skills").glob("*/SKILL.md")}
            for name in sorted(cli_on_disk - cli_in_zip):
                problems.append(f"引擎包里少了随行技能 {name}")
            for name in sorted(cli_in_zip - cli_on_disk):
                problems.append(f"引擎包里多出随行技能 {name}（engine/cli/skills 下已经没有它了）")
            cli_skills = len(cli_on_disk & cli_in_zip)
            glibc = len([n for n in engine_names if n.startswith("glibc/") and n.rsplit("/", 1)[-1] not in ("SOURCES.txt", "manifest.json")])
            glibc_set_counts = []
            for _set in SET_DIRS:
                prefix = _set["dir"] + "/"
                glibc_set_counts.append((_set["dir"], len([
                    n for n in engine_names if n.startswith(prefix)
                    and n.rsplit("/", 1)[-1] not in ("SOURCES.txt", "manifest.json")
                ])))

    src_count = check_engine_source_freshness(engine_bytes, problems)
    if problems:
        print("APK 里的引擎或原生库对不上，不出包：", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1
    glibc_summary = "、".join([f"2.31 有 {glibc} 个", *[f"{name} 有 {count} 个" for name, count in glibc_set_counts]])
    header_summary = "、".join(f"glibc {suite_id} 头 {count} 个" for suite_id, count in sorted(glibc_header_counts.items()))
    if header_summary:
        header_summary += f"、R 头 {r_headers} 个"
    else:
        header_summary = f"R 头 {r_headers} 个"
    print(f"ok：APK 里的引擎包就是当前源码刚打的那份（sha256 {expected[:16]}…，{len(engine_bytes)} 字节，"
          f"项目自有源码 {src_count} 个文件与 engine/ 逐字节一致，"
          f"{skills} 份内置技能、{cli_skills} 份随行技能、涂鸦/水彩图标 {doodle_icons}/{watercolor_icons} 个（各 153）、"
          f"ukiyoe 图标 {ukiyoe_icons} 个（要求 0）、水彩表面 {watercolor_surfaces} 个（要求 26）、新国风体两字重与 OFL 在、"
          f"glibc 运行库（{glibc_summary}）、{header_summary}）；"
          f"安装库固定路径下 {len(NATIVE_LIBS)} 个原生库（含 {len(OWN_NATIVE_LIBS)} 个自有程序）都在且与本地逐字节一致，标准 .proto 库也在，YQ 许可 {yq_asset_count} 个文件，"
          f"CMake 运行时资产 {cmake_runtime_members} 个文件也在，Poppler 运行资源 {poppler_runtime_members} 个文件、许可镜像与 5 个 ELF 全部核对通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
