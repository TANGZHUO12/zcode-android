#!/usr/bin/env python3
# 把 Go 工具链做成能在安卓上跑的版本，放进 android/prebuilts/（1.5.9；用户 2026-12-08 定：Go 做整套、全进安装包）。
#
#   android/prebuilts/jniLibs/arm64-v8a/    六个要执行的程序，都改名成 lib*.so（安卓只让执行安装包库目录里的程序）：
#                                            libzcgo.so（go）、libzcgofmt.so（gofmt）、libzcgo_compile.so、libzcgo_link.so、
#                                            libzcgo_asm.so、libzcgo_vet.so
#   android/prebuilts/go/go-src.zip         标准库源码和数据（精简过，约 59 MB 解开），App 首次启动时解到 files/go/<版本>/
#   android/prebuilts/go/SOURCES.txt        版本、每个输入和产物的校验值、怎么编的
#
#   python3 -I tools/fetch-go-toolchain.py            下载、编、写进 prebuilts（先 source tools/env.sh 不需要；需要 NDK）
#   python3 -I tools/fetch-go-toolchain.py --check    只核对：产物都在、和 SOURCES.txt 里记的校验值一致、ELF 的几条硬要求都满足
#
# 为什么不能直接拿官方发行包（2026-12-08 在小米测试机上以 App 身份实测，见 docs/泛办公与Go-可行性与实测.md）：
#   - 官方的 linux/arm64 包是给 Linux 编的：go version、gofmt 能跑，但 go build 一跑就被系统杀（SIGSYS）——它用到的
#     faccessat2 在安卓对 App 的系统调用过滤黑名单里。
#   - 为安卓编的「纯静态」版（CGO_ENABLED=0，esbuild 是那一种）编不了带第三方依赖的项目：它不带系统库，查不了域名，
#     go mod download 必败。
#   - 能用的只有这一种：GOOS=android 且 CGO_ENABLED=1，用 NDK 的 clang 链接安卓自己的 C 库（Termux 发行 Go 的做法）。
#     它不碰 faccessat2，域名走系统的解析器。代价是程序依赖 libc.so、libdl.so、liblog.so（都是系统自带的）。
#   - go 这个主程序因为有联网的代码，最后一步由 clang 链接，NDK 27 默认按 4KB 对齐；安卓 15 起有 16KB 内存页的手机
#     要求载入段对齐到 16KB，所以显式加 -Wl,-z,max-page-size=16384。make.bash 编出来的那几个工具是 Go 自己链接的，本来就是 64KB。
#
# 源码包只留编程序用得到的部分：去掉 src/cmd（编译器自己的源码）、*_test.go、testdata。整包 161.7 MB → 59.2 MB。
# 下载的东西全部按官方下载页给的校验值核对；产物全部记进 SOURCES.txt。
# 下载的包缓存在 ~/.zcode-android/go-cache/，不放进仓库。
import argparse
import hashlib
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PREBUILT = ROOT / "android" / "prebuilts"
JNIBS = PREBUILT / "jniLibs" / "arm64-v8a"
GO = PREBUILT / "go"
SOURCES = GO / "SOURCES.txt"
SRC_ZIP = GO / "go-src.zip"
CACHE = Path.home() / ".zcode-android" / "go-cache"
NDK_VERSION = "27.2.12479018"

GO_VERSION = "1.27.4"
# 官方下载页（go.dev/dl/?mode=json）给的校验值。换版本时两处一起改，再跑一遍本脚本。
INPUTS = {
    "src": (f"go{GO_VERSION}.src.tar.gz", "73cfb8571aec0c01177687db87163d46aa20e9779672772891aa17654d9a6099"),
    # 引导用的电脑版 Go（make.bash 要用一个现成的 Go 把自己编出来）。只支持这台开发机的 darwin/arm64。
    "bootstrap": (f"go{GO_VERSION}.darwin-arm64.tar.gz", "91a44a2b8a716600ad94a4f143e156116620db8828086a6e3602291be9bd0bb4"),
}
# pkg/tool/android_arm64 里的工具 → 打进包里的文件名。
TOOLS = [("compile", "libzcgo_compile.so"), ("link", "libzcgo_link.so"), ("asm", "libzcgo_asm.so"), ("vet", "libzcgo_vet.so")]
# 入口程序 → 打进包里的文件名。
COMMANDS = [("go", "libzcgo.so"), ("gofmt", "libzcgofmt.so")]
MIN_PAGE = 0x4000  # 16KB


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    return sha256(Path(path).read_bytes())


def log(text):
    print(text, flush=True)


def run(args, env=None, cwd=None):
    result = subprocess.run(args, env=env, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if result.returncode != 0:
        sys.stdout.write(result.stdout[-4000:])
        raise SystemExit(f"命令失败（退出码 {result.returncode}）：{args[0]}")
    return result.stdout


# ── 下载 ─────────────────────────────────────────────────────────────────────

def download(key):
    """按名字下载到缓存目录；已经在缓存里且校验值对得上的不再下载。"""
    name, expected = INPUTS[key]
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    if path.exists() and file_sha256(path) == expected:
        return path
    for base in ("https://go.dev/dl", "https://golang.google.cn/dl"):
        log(f"下载 {base}/{name}")
        try:
            urllib.request.urlretrieve(f"{base}/{name}", path)
        except Exception as error:  # noqa: BLE001  换下一个地址再试
            log(f"  没下下来：{error}")
            path.unlink(missing_ok=True)
            continue
        if file_sha256(path) == expected:
            return path
        path.unlink()
    raise SystemExit(f"下载不了 {name}，或者下载下来的校验值和官方给的对不上")


def extract(tarball, target):
    """把官方的 tar.gz 解到 [target]（里面是一个 go/ 目录）。解之前清空。"""
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True)
    with tarfile.open(tarball) as tar:
        # 只解普通文件和目录，不带链接和设备文件，也不允许条目跑到目标目录外面去。
        members = []
        for member in tar.getmembers():
            if member.isdir() or member.isfile():
                members.append(member)
            elif not member.issym() and not member.islnk():
                raise SystemExit(f"压缩包里有不认识的条目：{member.name}")
        tar.extractall(target, members=members)
    return target / "go"


def find_ndk():
    sdk = Path(os.environ.get("ANDROID_HOME", Path.home() / "Library" / "Android" / "sdk"))
    ndk = Path(os.environ.get("ZCODE_NDK", sdk / "ndk" / NDK_VERSION))
    tools = ndk / "toolchains" / "llvm" / "prebuilt" / "darwin-x86_64" / "bin"
    for name in ("aarch64-linux-android29-clang", "llvm-strip", "llvm-readelf"):
        if not (tools / name).exists():
            raise SystemExit(f"找不到 NDK 的 {name}：{tools}（可以用 ZCODE_NDK 指定别的 NDK 目录）")
    return tools


# ── ELF 的几条硬要求 ─────────────────────────────────────────────────────────

def elf_report(path):
    """读文件头和程序头：类型、解释器、载入段的最小对齐。安卓只让执行安装库目录里的程序，所以必须是带系统加载器的 PIE。"""
    data = Path(path).read_bytes()
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1 or struct.unpack_from("<H", data, 18)[0] != 183:
        raise SystemExit(f"{Path(path).name} 不是 64 位小端的 AArch64 ELF")
    e_type = struct.unpack_from("<H", data, 16)[0]
    phoff = struct.unpack_from("<Q", data, 32)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 54)
    interp, aligns = None, []
    for index in range(phnum):
        p_type, p_flags, p_offset, p_vaddr, p_paddr, p_filesz, p_memsz, p_align = struct.unpack_from("<IIQQQQQQ", data, phoff + index * phentsize)
        if p_type == 3:  # PT_INTERP
            interp = data[p_offset:p_offset + p_filesz].rstrip(b"\0").decode()
        elif p_type == 1:  # PT_LOAD
            aligns.append(p_align)
    return e_type, interp, min(aligns)


def check_elf(path):
    name = Path(path).name
    e_type, interp, align = elf_report(path)
    if e_type != 3:
        raise SystemExit(f"{name} 不是 PIE（ELF 类型 {e_type}）：在安卓上执行不了")
    if interp != "/system/bin/linker64":
        raise SystemExit(f"{name} 的系统加载器是 {interp!r}，不是 /system/bin/linker64")
    if align < MIN_PAGE:
        raise SystemExit(f"{name} 的载入段只对齐到 {align:#x}，不到 16KB")
    if name == "libzcgo.so" and b"faccessat2" in Path(path).read_bytes():
        raise SystemExit(f"{name} 里有 faccessat2：这不是为安卓编的（见文件头的说明）")


# ── 编 ───────────────────────────────────────────────────────────────────────

def build():
    ndk = find_ndk()
    work = CACHE / "work"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    tree = extract(download("src"), work / "go")
    bootstrap = extract(download("bootstrap"), work / "bootstrap")

    env = dict(os.environ)
    env.update({
        "GOROOT_BOOTSTRAP": str(bootstrap),
        "GOOS": "android", "GOARCH": "arm64", "CGO_ENABLED": "1",
        "CC": str(ndk / "aarch64-linux-android29-clang"),
        "GOTOOLCHAIN": "local", "GOFLAGS": "-mod=mod", "GO111MODULE": "off",
        "GOPATH": str(work / "gopath"), "GOMODCACHE": str(work / "gopath" / "pkg" / "mod"), "GOCACHE": str(work / "gocache"),
        # 构建机上不放任何用户自己的 Go 配置。
        "GOENV": "off", "GOPROXY": "off",
    })
    log(f"编工具链（Go {GO_VERSION}，为安卓）…")
    output = run(["./make.bash"], env=env, cwd=tree / "src")
    if "Installed Go for android/arm64" not in output:
        sys.stdout.write(output[-3000:])
        raise SystemExit("make.bash 没有报告编成功")

    # 入口程序单独编（make.bash 只把电脑版的 go 装进 bin/）。用刚编出来的工具链：GOROOT 指向这棵树。
    env["GOROOT"] = str(tree)
    out = work / "out"
    out.mkdir()
    # go 主程序要显式加 16KB 对齐参数（见文件头）。
    outputs = {}
    for package, name in (("cmd/gofmt", "libzcgofmt.so"), ("cmd/go", "libzcgo.so")):
        log(f"编 {package}…")
        stripped = out / name
        run([str(tree / "bin" / "go"), "build", "-trimpath", "-ldflags", "-s -w -extldflags=-Wl,-z,max-page-size=16384",
             "-o", str(out / (name + ".unstripped")), package], env=env, cwd=tree)
        run([str(ndk / "llvm-strip"), "-o", str(stripped), str(out / (name + ".unstripped"))])
        outputs[name] = stripped
    for tool, name in TOOLS:
        stripped = out / name
        run([str(ndk / "llvm-strip"), "-o", str(stripped), str(tree / "pkg" / "tool" / "android_arm64" / tool)])
        outputs[name] = stripped
    for name, path in outputs.items():
        check_elf(path)
    return tree, outputs


def pack_sources(tree, out):
    """标准库源码和数据打成一个确定性的 zip（固定时间戳、排序）：同样的内容每次得到同样的包。"""
    entries = []
    for folder in ("src", "lib", "pkg/include"):
        base = tree / folder
        for root, dirs, files in os.walk(base):
            # testdata 哪一层都不要；src/cmd（编译器自己的源码）只去掉最上面那一层。
            dirs[:] = sorted(d for d in dirs if d != "testdata" and not (folder == "src" and Path(root) == base and d == "cmd"))
            for name in sorted(files):
                if folder == "src" and name.endswith("_test.go"):
                    continue
                path = Path(root) / name
                entries.append((path.relative_to(tree).as_posix(), path.read_bytes()))
    for name in ("VERSION", "go.env"):
        entries.append((name, (tree / name).read_bytes()))
    entries.sort()
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)
    return entries


def write_sources(outputs, count):
    lines = [
        "Go 工具链（为安卓编）——来源和校验值。由 tools/fetch-go-toolchain.py 生成，不要手改。",
        "",
        f"Go {GO_VERSION}（https://go.dev/dl），许可证 BSD-3-Clause（见 go-src.zip 里的 src/LICENSE）。",
        f"编法：GOOS=android GOARCH=arm64 CGO_ENABLED=1，C 编译器是 NDK {NDK_VERSION} 的 aarch64-linux-android29-clang；",
        "入口程序另加 -trimpath 和 -ldflags \"-s -w -extldflags=-Wl,-z,max-page-size=16384\"；全部用 llvm-strip 去掉调试信息。",
        "为什么这么做见脚本头部的说明。",
        "",
        "输入（官方下载页给的校验值）：",
    ]
    for key, (name, expected) in INPUTS.items():
        lines.append(f"  {expected}  {name}")
    lines += ["", "产出（每行「校验值  路径」，engine/build-engine.mjs 打包前会核对 go-src.zip 这一行）："]
    for _, name in COMMANDS + TOOLS:
        lines.append(f"  {file_sha256(outputs[name])}  jniLibs/arm64-v8a/{name}")
    lines.append(f"  {file_sha256(SRC_ZIP)}  go/go-src.zip")
    lines += [
        "",
        "  go-src.zip 共 %d 个文件：src 去掉 cmd、*_test.go、testdata；加 lib、pkg/include、VERSION、go.env。" % count,
    ]
    SOURCES.write_text("\n".join(lines) + "\n", encoding="utf-8")


def refresh_jni_manifest():
    lines = [f"{file_sha256(p)}  {p.name}" for p in sorted(JNIBS.glob("*.so"))]
    (JNIBS.parent / "SHA256SUMS.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")


def install():
    tree, outputs = build()
    JNIBS.mkdir(parents=True, exist_ok=True)
    for name, path in outputs.items():
        shutil.copyfile(path, JNIBS / name)
    outputs = {name: JNIBS / name for name in outputs}
    count = len(pack_sources(tree, SRC_ZIP))
    write_sources(outputs, count)
    refresh_jni_manifest()
    total = sum(p.stat().st_size for p in outputs.values())
    log(f"完成：六个程序共 {total / 1048576:.1f} MB，源码包 {SRC_ZIP.stat().st_size / 1048576:.1f} MB（{count} 个文件）")
    log("把 tools/fetch-go-toolchain.py --check 跑一遍，再把 tools/test-command-tools.cjs 里的清单补上（见 docs/03）")


def check():
    """核对仓库里的产物：都在、和 SOURCES.txt 记的校验值一致、ELF 的硬要求都满足。"""
    if not SOURCES.exists():
        raise SystemExit(f"缺少 {SOURCES}（先跑 python3 -I tools/fetch-go-toolchain.py）")
    recorded = {}
    for line in SOURCES.read_text(encoding="utf-8").splitlines():
        # 「产出」一节的每一行是「校验值  路径」。
        parts = line.split()
        if len(parts) == 2 and len(parts[0]) == 64:
            recorded[parts[1]] = parts[0]
    expected = [f"jniLibs/arm64-v8a/{name}" for _, name in COMMANDS + TOOLS] + ["go/go-src.zip"]
    for rel in expected:
        if rel not in recorded:
            raise SystemExit(f"SOURCES.txt 里没有记 {rel}")
        path = PREBUILT / rel
        if not path.exists():
            raise SystemExit(f"缺少 {path}")
        if file_sha256(path) != recorded[rel]:
            raise SystemExit(f"{rel} 和 SOURCES.txt 里记的校验值对不上")
    for _, name in COMMANDS + TOOLS:
        check_elf(JNIBS / name)
    with zipfile.ZipFile(SRC_ZIP) as z:
        names = set(z.namelist())
        for must in ("VERSION", "go.env", "src/runtime/runtime.go", "src/fmt/print.go", "pkg/include/textflag.h", "lib/time/zoneinfo.zip"):
            if must not in names:
                raise SystemExit(f"go-src.zip 里缺少 {must}")
        bad = [n for n in names if n.startswith("src/cmd/") or n.endswith("_test.go") or "/testdata/" in n]
        if bad:
            raise SystemExit(f"go-src.zip 里混进了不该带的：{bad[:3]}")
    log(f"ok：Go 工具链的 7 个产物都在、校验值一致、ELF 的硬要求都满足（{len(names)} 个源码文件）")


def main():
    parser = argparse.ArgumentParser(description="把 Go 工具链做成能在安卓上跑的版本")
    parser.add_argument("--check", action="store_true", help="只核对仓库里的产物，不下载也不编")
    args = parser.parse_args()
    if sys.platform != "darwin" or os.uname().machine != "arm64":
        raise SystemExit("这个脚本只在 darwin/arm64 的开发机上跑过（NDK 的路径和引导用的 Go 都是按它写的）")
    check() if args.check else install()


if __name__ == "__main__":
    main()
