#!/usr/bin/env python3
"""出包后核对 APK 里带的东西是不是刚打的那一份。对不上就不出包。

    python3 -I tools/check-apk-engine.py [APK 的路径]

为什么要有这一道（2026-12-13，用户：「要保证其他用户覆盖更新之后不会出这种问题」）：
用户点新的 APK 是覆盖更新，装上之后 App 自己把引擎包解压到 files/engine/<指纹>/ 跑。所以 APK 里那一份
引擎必须完整、而且是刚打的那一份。这两样都出过事：

1. 引擎包的拷贝清单是手写的（engine/build-engine.mjs），漏过文件——引擎启动时 import 失败，被 try/catch
   吃掉，那几个服务静默不启动。用户在平板上看到的是「技能是新的，MCP 还是 5 个，CLI 显示服务没起来」。
2. Gradle 的 assets 有缓存：引擎重打之后，编出来的 APK 里可能还是旧的那份引擎包。

这里核四样：
  - APK 里 assets/engine.zip 的 sha256，等于 engine/out/engine.sha256（刚打的那份）；
  - 引擎包里几个关键文件都在（入口、护栏、配置读写、媒体、CLI、glibc）；
  - APK 的安装库里 CLI 那几个原生文件都在（加载器、启动器、glibc 版护栏、垫片）；
  - 引擎包里的内置技能，和 engine/skills/ 下现有的逐个对得上（少一份就是漏拷）。

「引擎自己的脚本 import 的文件都在拷贝清单里」由 tools/test-engine-package.mjs 静态查，这里只管打进 APK 的结果。
"""
import hashlib
import io
import json
import sys
import tarfile
import zipfile
from pathlib import Path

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
    "gdb/index.mjs", "gdb/protocol.mjs", "gdb/target.mjs", "gdb/sandbox.mjs", "gdb/mi.mjs", "gdb/session.mjs", "gdb/server.mjs", "gdb/broker.mjs", "gdb/agent-server.mjs", "gdb/register.mjs", "gdb/rules-writer.mjs", "gdb/write-rules.mjs",
    "zoneinfo/manifest.json", "zoneinfo/zone.tab", "zoneinfo/UTC", "zoneinfo/Asia/Shanghai",
    # 1.7.4：外置工具 cc 编纯 C 库用的 glibc 2.31 / 2.41 两套头。大小写冲突（8 对只差大小写的路径）在 macOS 上放不进
    # 普通目录，所以是确定性 tar.xz；关键头在压缩包里，下面 check_header_assets 会打开核对。R 4.5.1 的头是普通目录，
    # 随 cli/ 整目录拷走，另外逐个文件和磁盘上的 engine/cli/r-include/ 对。
    "glibc-include/231.tar.xz", "glibc-include/241.tar.xz", "glibc-include/manifest.json", "glibc-include/SOURCES.txt",
    "cli/r-include/R.h", "cli/r-include/Rinternals.h", "cli/r-include/Rdefines.h",
    "cli/r-include/R_ext/Rdynload.h", "cli/r-include/R_ext/GraphicsEngine.h",
    # protoc 的 shell 函数（1.7.x）：少了它模型命令里就没有 protoc 函数。
    "protoc-tools.mjs",
]
for _set in SET_DIRS:
    ENGINE_FILES += [f"{_set['dir']}/{_set['loader']}", f"{_set['dir']}/libc.so.6"]
NATIVE_LIBS = ["libld231.so", *[f"libld{item['id']}.so" for item in SET_DIRS], "libzccli.so", "libzcguard31.so", "libzcshim.so", "libzcguard.so", "libzcrun.so",
               "libprotocbin.so", "libprotoc.so", "libabsl_log_initialize.so", "libprotocgenupb.so", "libprotocgenupbminitable.so", "libprotocgenupbdefs.so",
               "libzcgdb.so", "libzcgdbfs.so"]
GDB_ASSETS = ["gdb/gdb-runtime.tar.xz", "gdb/gdb-version.txt", "gdb/SOURCES.txt", "gdb/gdb-manifest.json"]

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


def main():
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
        libs = {n.rsplit("/", 1)[-1] for n in names if n.startswith("lib/") and n.endswith(".so")}
        for lib in NATIVE_LIBS:
            if lib not in libs:
                problems.append(f"APK 的安装库里没有 {lib}（CLI 环境起不来）")
                continue
            # 不只看「有」：每个原生库都必须和本次源码重编出的那一份逐字节一致。
            packaged = "lib/arm64-v8a/" + lib
            local = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a" / lib
            if packaged in names and local.is_file() and sha256(apk.read(packaged)) != sha256(local.read_bytes()):
                problems.append(f"APK 里的 {lib} 和本次构建的原生库对不上")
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

        with zipfile.ZipFile(__import__("io").BytesIO(engine_bytes)) as engine:
            engine_names = set(engine.namelist())
            for name in ENGINE_FILES:
                if name not in engine_names:
                    problems.append(f"引擎包里没有 {name}")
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
    print(f"ok：APK 里的引擎包就是刚打的那份（sha256 {expected[:16]}…，{len(engine_bytes)} 字节，"
          f"{skills} 份内置技能、{cli_skills} 份随行技能、glibc 运行库（{glibc_summary}）、{header_summary}）；"
          f"安装库里的 {len(NATIVE_LIBS)} 个原生文件都在，标准 .proto 库也在")
    return 0


if __name__ == "__main__":
    sys.exit(main())
