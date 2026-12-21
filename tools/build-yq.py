#!/usr/bin/env python3
"""从固定的官方 Go module 构建受限 Android YQ；--check 只读核对已有产物。"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "tools" / "yq"
WORK = ROOT / ".build" / "yq"
PREBUILT = ROOT / "android" / "prebuilts" / "yq"
OUTPUT = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a" / "libyq.so"
MANIFEST = ROOT / "android" / "prebuilts" / "jniLibs" / "SHA256SUMS.txt"
SOURCES = PREBUILT / "SOURCES.txt"
LICENSES = PREBUILT / "LICENSES"
LICENSE_ASSETS = ROOT / "android" / "app" / "src" / "main" / "assets" / "licenses" / "yq"

YQ_VERSION = "v4.55.1"
YQ_MODULE = "github.com/mikefarah/yq/v4"
YQ_COMMIT = "c445872bc57a912fb752f753abb620fd249f8f09"
YQ_SUM = "h1:RJaETtB9f6nzWkGlRrBDnkjzp5hG8WxAqi/zhtVeCCg="
GO_VERSION = "1.27.4"
GO_ARCHIVE_NAME = f"go{GO_VERSION}.darwin-arm64.tar.gz"
GO_SHA256 = "91a44a2b8a716600ad94a4f143e156116620db8828086a6e3602291be9bd0bb4"
BUILD_TAGS = "yq_nolua,yq_noshell,yq_nosh"
MIN_PAGE = 0x4000
SOURCE_FILES = ["go.mod", "go.sum", "main.go", "main_test.go", "policy.go", "../build-yq.py"]


def file_bytes(path):
    return Path(path).read_bytes()


def file_sha256(path):
    return hashlib.sha256(file_bytes(path)).hexdigest()


def run(args, env, cwd=None):
    result = subprocess.run(
        [str(item) for item in args], cwd=cwd, env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=900,
    )
    if result.returncode != 0:
        sys.stdout.write(result.stdout[-6000:])
        raise SystemExit(f"命令失败（退出码 {result.returncode}）：{args[0]}")
    return result.stdout


def run_with_proxy_fallback(args, env, cwd=None):
    """Go 只在 404/410 时自动换代理；连接超时需要显式换源，模块仍受 go.sum/sumdb 校验。"""
    errors = []
    for proxy in ("https://proxy.golang.org,direct", "https://goproxy.cn,direct"):
        try:
            return run(args, dict(env, GOPROXY=proxy), cwd)
        except SystemExit as error:
            errors.append(str(error))
    raise SystemExit("官方 Go proxy 和后备镜像都失败：" + "；".join(errors))


def source_fingerprint():
    digest = hashlib.sha256()
    for name in SOURCE_FILES:
        path = SOURCE / name
        digest.update(name.encode())
        digest.update(b"\0")
        digest.update(file_bytes(path))
        digest.update(b"\0")
    return digest.hexdigest()


def elf_report(path):
    data = file_bytes(path)
    if len(data) < 64 or data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise SystemExit("libyq.so 不是 ELF64 小端文件")
    if struct.unpack_from("<H", data, 18)[0] != 183:
        raise SystemExit("libyq.so 不是 AArch64")
    e_type = struct.unpack_from("<H", data, 16)[0]
    phoff = struct.unpack_from("<Q", data, 32)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 54)
    interp = None
    aligns = []
    needed = []
    for index in range(phnum):
        offset = phoff + index * phentsize
        p_type, _, p_offset, _, _, p_filesz, _, p_align = struct.unpack_from("<IIQQQQQQ", data, offset)
        if p_type == 3:  # PT_INTERP
            interp = data[p_offset:p_offset + p_filesz].rstrip(b"\0").decode()
        elif p_type == 1:  # PT_LOAD
            aligns.append(p_align)
        elif p_type == 2:  # PT_DYNAMIC；CGO_ENABLED=0 时不应出现 DT_NEEDED。
            for entry in range(p_offset, p_offset + p_filesz, 16):
                tag, value = struct.unpack_from("<qQ", data, entry)
                if tag == 0:
                    break
                if tag == 1:
                    needed.append(value)
    if e_type != 3:
        raise SystemExit(f"libyq.so 不是 PIE（ELF 类型 {e_type}）")
    if interp != "/system/bin/linker64":
        raise SystemExit(f"libyq.so 的解释器是 {interp!r}，不是 /system/bin/linker64")
    if not aligns or min(aligns) < MIN_PAGE:
        raise SystemExit(f"libyq.so 的载入段对齐不足 16KB：{aligns}")
    if needed:
        raise SystemExit(f"libyq.so 不应有额外 DT_NEEDED：{needed}")
    if b"faccessat2" in data:
        raise SystemExit("libyq.so 含 faccessat2，不是可接受的 Android Go 产物")
    return {"type": e_type, "interpreter": interp, "minLoadAlign": min(aligns), "needed": needed}


def safe_extract_go(archive, target):
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True)
    with tarfile.open(archive) as tar:
        members = []
        for member in tar.getmembers():
            path = Path(member.name)
            if path.is_absolute() or ".." in path.parts:
                raise SystemExit(f"Go 包里有不安全路径：{member.name}")
            if member.isdir() or member.isfile():
                members.append(member)
            elif not member.issym() and not member.islnk():
                raise SystemExit(f"Go 包里有不支持的条目：{member.name}")
        tar.extractall(target, members=members, filter="data")
    return target / "go"


def prepare_go():
    download_dir = WORK / "downloads"
    download_dir.mkdir(parents=True, exist_ok=True)
    local_archive = download_dir / GO_ARCHIVE_NAME
    existing = Path.home() / ".zcode-android" / "go-cache" / GO_ARCHIVE_NAME
    candidates = [existing, local_archive]
    archive = None
    for candidate in candidates:
        if candidate.is_file() and file_sha256(candidate) == GO_SHA256:
            archive = candidate
            break
    if archive is None:
        url = f"https://dl.google.com/go/{GO_ARCHIVE_NAME}"
        print(f"下载官方 Go：{url}", flush=True)
        urllib.request.urlretrieve(url, local_archive)
        if file_sha256(local_archive) != GO_SHA256:
            raise SystemExit("Go 工具链的 SHA-256 与官方值不一致")
        archive = local_archive
    go = safe_extract_go(archive, WORK / "toolchain") / "bin" / "go"
    return go


def go_environment():
    env = {
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(WORK / "home"),
        "GOENV": "off",
        "GOTOOLCHAIN": "local",
        "GOPATH": str(WORK / "gopath"),
        "GOMODCACHE": str(WORK / "gopath" / "pkg" / "mod"),
        "GOCACHE": str(WORK / "gocache"),
        "GOTMPDIR": str(WORK / "tmp"),
        "GOPROXY": "https://proxy.golang.org,https://goproxy.cn,direct",
        "GOSUMDB": "sum.golang.org",
        "GOFLAGS": "-mod=readonly",
        "CGO_ENABLED": "0",
    }
    for key in ("HOME", "GOPATH", "GOMODCACHE", "GOCACHE", "GOTMPDIR"):
        Path(env[key]).mkdir(parents=True, exist_ok=True)
    return env


def collect_licenses(go, env):
    if LICENSES.exists():
        shutil.rmtree(LICENSES)
    LICENSES.mkdir(parents=True)
    # 只核对 Android 产物实际 import 的模块；go list -m all 还会包含不随包分发的测试依赖。
    output = run_with_proxy_fallback([
        go, "list", "-deps", "-tags", BUILD_TAGS, "-f",
        "{{if .Module}}{{.Module.Path}}@{{.Module.Version}}{{end}}", ".",
    ], env, SOURCE)
    modules = sorted({line for line in output.splitlines() if line and line != "local.zcode/yq-safe@"})
    copied = 0
    missing = []
    for module in modules:
        name, version = module.rsplit("@", 1)
        info = json.loads(run_with_proxy_fallback(
            [go, "mod", "download", "-json", name + "@" + version], env, SOURCE,
        ))
        directory = info.get("Dir")
        if not directory:
            raise SystemExit("无法定位 Go 模块目录以核对许可：" + name)
        module_dir = Path(directory)
        license_files = [
            path for path in sorted(module_dir.iterdir())
            if path.is_file() and path.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE"))
        ]
        if not license_files:
            missing.append(module)
            continue
        safe_name = (name + "@" + version).replace("/", "_")
        target = LICENSES / safe_name
        target.mkdir()
        for path in license_files:
            shutil.copyfile(path, target / path.name)
            copied += 1
    if missing:
        raise SystemExit("以下实际发布模块顶层没有找到许可文件，需要人工核对：" + ", ".join(missing))
    digest = hashlib.sha256()
    for path in sorted(LICENSES.rglob("*")):
        if path.is_file():
            digest.update(path.relative_to(LICENSES).as_posix().encode())
            digest.update(b"\0")
            digest.update(file_bytes(path))
            digest.update(b"\0")
    return copied, digest.hexdigest()


def write_sources(report):
    PREBUILT.mkdir(parents=True, exist_ok=True)
    content = f"""YQ 内置 Android 构建记录
============================
upstream={YQ_MODULE}
version={YQ_VERSION}
commit={YQ_COMMIT}
module_sum={YQ_SUM}
go_version={GO_VERSION}
go_darwin_arm64_sha256={GO_SHA256}
go_os=android
go_arch=arm64
cgo_enabled=0
build_mode=pie
build_tags={BUILD_TAGS}
build_flags=-trimpath -buildvcs=false -mod=readonly -ldflags=-s -w
entry_source_sha256={report['sourceSHA']}
license_files={report['licenseFiles']}
licenses_sha256={report['licenseSHA']}
output=android/prebuilts/jniLibs/arm64-v8a/libyq.so
output_bytes={report['bytes']}
output_sha256={report['sha256']}
output_mode=0755
elf_type={report['elf']['type']}
elf_interpreter={report['elf']['interpreter']}
elf_min_load_align={report['elf']['minLoadAlign']}
elf_needed={len(report['elf']['needed'])}
contains_faccessat2=false
重复构建字节一致=true
官方模块由 Go sum db / go.sum 校验；自建 Android 产物不使用官方 Linux 二进制哈希代替。
"""
    SOURCES.write_text(content, encoding="utf-8")


def sync_license_assets():
    """把实际随包需要的 YQ 许可和来源记录同步进 Android assets，避免只留在开发目录。"""
    if LICENSE_ASSETS.exists():
        shutil.rmtree(LICENSE_ASSETS)
    LICENSE_ASSETS.mkdir(parents=True)
    shutil.copytree(LICENSES, LICENSE_ASSETS / "LICENSES")
    shutil.copyfile(SOURCES, LICENSE_ASSETS / "SOURCES.txt")


def check_license_assets():
    expected = {"SOURCES.txt": SOURCES}
    expected.update({
        f"LICENSES/{path.relative_to(LICENSES).as_posix()}": path
        for path in LICENSES.rglob("*") if path.is_file()
    })
    actual = {
        path.relative_to(LICENSE_ASSETS).as_posix(): path
        for path in LICENSE_ASSETS.rglob("*") if path.is_file()
    } if LICENSE_ASSETS.is_dir() else {}
    if set(actual) != set(expected):
        raise SystemExit("YQ 的 APK 许可资产与 android/prebuilts/yq 不一致；需要重建同步")
    for relative, source in expected.items():
        if file_bytes(source) != file_bytes(actual[relative]):
            raise SystemExit(f"YQ 的 APK 许可资产内容不一致：{relative}")


def current_report():
    if not OUTPUT.is_file() or not SOURCES.is_file():
        raise SystemExit("缺少 libyq.so 或 SOURCES.txt")
    fields = {}
    for line in SOURCES.read_text(encoding="utf-8").splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            fields[key] = value
    if fields.get("version") != YQ_VERSION or fields.get("commit") != YQ_COMMIT:
        raise SystemExit("SOURCES.txt 的 YQ 版本或提交不是当前固定值")
    if fields.get("entry_source_sha256") != source_fingerprint():
        raise SystemExit("YQ 安全入口源码或构建脚本已变化，但没有重编")
    if fields.get("output_sha256") != file_sha256(OUTPUT):
        raise SystemExit("libyq.so 与 SOURCES.txt 的 SHA-256 不一致")
    if fields.get("output_bytes") != str(OUTPUT.stat().st_size):
        raise SystemExit("libyq.so 的大小与 SOURCES.txt 不一致")
    if stat.S_IMODE(OUTPUT.stat().st_mode) != 0o755:
        raise SystemExit("libyq.so 没有 0755 执行权限")
    report = elf_report(OUTPUT)
    manifest_line = file_sha256(OUTPUT) + "  libyq.so"
    if manifest_line not in MANIFEST.read_text(encoding="utf-8").splitlines():
        raise SystemExit("SHA256SUMS.txt 没有当前 libyq.so 的校验行")
    license_digest = hashlib.sha256()
    for path in sorted(LICENSES.rglob("*")):
        if path.is_file():
            license_digest.update(path.relative_to(LICENSES).as_posix().encode())
            license_digest.update(b"\0")
            license_digest.update(file_bytes(path))
            license_digest.update(b"\0")
    if fields.get("licenses_sha256") != license_digest.hexdigest():
        raise SystemExit("YQ 第三方许可与 SOURCES.txt 不一致")
    check_license_assets()
    return report


def build():
    go = prepare_go()
    env = go_environment()
    version = run([go, "version"], env).strip()
    if version != f"go version go{GO_VERSION} darwin/arm64":
        raise SystemExit("Go 工具链版本不符合：" + version)
    run_with_proxy_fallback([go, "mod", "download"], env, SOURCE)
    module_info = json.loads(run_with_proxy_fallback([go, "mod", "download", "-json", f"{YQ_MODULE}@{YQ_VERSION}"], env, SOURCE))
    origin_hash = module_info.get("Origin", {}).get("Hash")
    if module_info.get("Sum") != YQ_SUM or (origin_hash is not None and origin_hash != YQ_COMMIT):
        raise SystemExit("YQ 官方模块的 Sum 或返回的提交与固定值不一致")
    # 后续测试和构建若仍缺模块，也走同一套官方优先、镜像后备且 go.sum 不变的下载链。
    test_env = dict(env, GOOS="darwin", GOARCH="arm64")
    run_with_proxy_fallback([go, "test", "./..."], test_env, SOURCE)
    first = WORK / "libyq.first.so"
    second = WORK / "libyq.second.so"
    build_env = dict(env, GOOS="android", GOARCH="arm64")
    args = [go, "build", "-trimpath", "-buildvcs=false", "-buildmode=pie", "-tags", BUILD_TAGS, "-ldflags", "-s -w"]
    run_with_proxy_fallback([*args, "-o", first, "."], build_env, SOURCE)
    run_with_proxy_fallback([*args, "-o", second, "."], build_env, SOURCE)
    if file_bytes(first) != file_bytes(second):
        raise SystemExit("同一输入重复构建的 libyq.so 字节不一致")
    elf = elf_report(first)
    license_files, license_sha = collect_licenses(go, build_env)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(first, OUTPUT)
    OUTPUT.chmod(0o755)
    report = {
        "sourceSHA": source_fingerprint(),
        "licenseFiles": license_files,
        "licenseSHA": license_sha,
        "bytes": OUTPUT.stat().st_size,
        "sha256": file_sha256(OUTPUT),
        "elf": elf,
    }
    write_sources(report)
    sync_license_assets()
    check_license_assets()
    run([sys.executable, "-I", ROOT / "tools" / "jni-manifest.py"], dict(os.environ), ROOT)
    print(json.dumps({"output": str(OUTPUT), **{k: report[k] for k in ("bytes", "sha256")}, "elf": elf}, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        elf = current_report()
        print(f"YQ {YQ_VERSION} 产物、源码、许可与 JNI 清单一致；{OUTPUT.stat().st_size} 字节；{file_sha256(OUTPUT)}；ELF={elf}")
    else:
        build()


if __name__ == "__main__":
    main()
