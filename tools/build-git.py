#!/usr/bin/env python3
# 给 App 编一份自己的 git（2.56.x），放进安装包（1.6.2）。
#
#   android/prebuilts/jniLibs/arm64-v8a/libzcgit.so   git 本体（要执行的程序，改名成 lib*.so；安装后在 files/bin 里建一个叫 git 的链接）
#   engine/git-core/git-submodule、git-sh-setup、git-sh-i18n   git 自己带的几个脚本（子模块要用），解释器行改成 /system/bin/sh
#   engine/git-core/templates/                         git init 用的模板（各色 hook 样例、info/exclude）
#   engine/git-core/SOURCES.txt                        版本、源码和产物的校验值、怎么编的
#
#   python3 -I tools/build-git.py            下载源码、打补丁、编、核对、写产物（需要 NDK 27.2）
#   python3 -I tools/build-git.py --check    只核对：产物都在、和 SOURCES.txt 里的校验值一致、ELF 的几条硬要求都满足
#
# 为什么不用 Termux 现成的 git 包（2026-12-10 下载核对过，数字见 docs/1.6.2-方案与进度.md）：
#   - Termux 的 git 写死依赖 libcurl、openssl、pcre2、libiconv 这一组，压缩后一共约 6.5 MB；其中 openssl 就占 2.7 MB。
#   - 我们只要 git 本身：https 交给 App 自带的 Node（engine/git-core/git-remote-https.mjs），不编 curl 和 openssl；
#     git grep -P（perl 正则）用不了，如实写进技能。这样 git 压缩后约 1.75 MB，只依赖系统自带的 libz 和 libc。
#   - git 自己的 https 实现要的证书、代理那一套配置在这里也用不上（见那个 .mjs 的文件头）。
#
# 和 Termux 一样必须打的一个补丁：安卓的 libc 没有「线程取消」这组函数（pthread_setcancelstate），
# git 的 run-command.c 里两处调用要包起来（Termux 的 packages/git/run-command.c.patch 是同一个意思）。
# Termux 另外几个补丁这里不打，各有理由：
#   - disable-fdsan（关掉安卓的文件描述符检查）：那是人家为了让 git 跑在共享存储上；我们的仓库都在 App 私有目录里，
#     不到万不得已不关系统的检查。真机上要是撞上了再说（见 docs/1.6.2-方案与进度.md 的待验清单）。
#   - config.c（把「保护 .git/config 失败」从报错降成警告）：共享存储上的问题，同上；何况那是把一个安全相关的报错降级。
#   - tempfile.c（默认临时目录）、help.c、daemon 的 syslog：我们设了 TMPDIR、不带 git-daemon，用不着。
#
# 源码包按 kernel.org 公布的校验值核对（它的 sha256sums.asc）；产物记进 SOURCES.txt。
# 下载的东西缓存在 ~/.zcode-android/git-cache/，不放进仓库。
import argparse
import hashlib
import os
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JNIBS = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
GIT_CORE = ROOT / "engine" / "git-core"
SOURCES = GIT_CORE / "SOURCES.txt"
CACHE = Path.home() / ".zcode-android" / "git-cache"
NDK_VERSION = "27.2.12479018"
API = 29  # App 的 minSdk

GIT_VERSION = "2.56.1"
TARBALL = f"git-{GIT_VERSION}.tar.xz"
# kernel.org 的 sha256sums.asc 里 git-2.56.1.tar.xz 那一行。
TARBALL_SHA256 = "f0b0bf89264b9bd2e1c640363e7529643989da76281600473c50745cd34a607f"
TARBALL_URLS = [
    f"https://mirrors.edge.kernel.org/pub/software/scm/git/{TARBALL}",
    f"https://kernel.org/pub/software/scm/git/{TARBALL}",
]
MIN_PAGE = 0x4000  # 16KB
# 允许依赖的库：都是系统自带的。多一个都不行（多出来的多半是 Termux 路径或者我们没带的库）。
ALLOWED_NEEDED = {"libc.so", "libdl.so", "libz.so", "libm.so"}
# 编进去的默认 shell：安卓没有 /bin/sh。
SHELL_PATH = "/system/bin/sh"
# git 自带的脚本：源文件名 → 放进 git-core 的名字。子模块（git submodule）要用前三个。
SCRIPTS = [("git-submodule.sh", "git-submodule"), ("git-sh-setup.sh", "git-sh-setup"), ("git-sh-i18n.sh", "git-sh-i18n")]


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    return sha256(Path(path).read_bytes())


def log(text):
    print(text, flush=True)


def run(args, env=None, cwd=None, okay=False):
    result = subprocess.run([str(a) for a in args], env=env, cwd=cwd)
    if result.returncode != 0 and not okay:
        raise SystemExit(f"命令失败了（{result.returncode}）：{' '.join(str(a) for a in args[:6])}…")
    return result.returncode


def download():
    """下载源码包，按 kernel.org 的校验值核对。缓存里已经有、校验值对得上的就不重复下。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / TARBALL
    if path.exists() and file_sha256(path) == TARBALL_SHA256:
        return path
    for url in TARBALL_URLS:
        log(f"下载 {url}")
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                data = response.read()
        except OSError as error:
            log(f"  不行：{error}")
            continue
        if sha256(data) != TARBALL_SHA256:
            raise SystemExit(f"{url} 下下来的东西校验值不对（{sha256(data)}），不要它")
        path.write_bytes(data)
        return path
    raise SystemExit(f"源码包下不下来，或者校验值不对（应当是 {TARBALL_SHA256}）。手动放到 {path} 再跑一遍。")


def find_ndk():
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or (Path.home() / "Library" / "Android" / "sdk")
    base = Path(sdk) / "ndk" / NDK_VERSION / "toolchains" / "llvm" / "prebuilt"
    for host in ("darwin-x86_64", "darwin", "linux-x86_64"):
        if (base / host / "bin" / f"aarch64-linux-android{API}-clang").exists():
            return base / host / "bin"
    raise SystemExit(f"找不到 NDK {NDK_VERSION}（在 {sdk} 下）。git 要用它交叉编译。")


def elf_report(path):
    """ELF64 的几样事实：机器类型、解释器、载入段对齐、依赖的库、写死的搜索路径。"""
    data = Path(path).read_bytes()
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise SystemExit(f"{path} 不是 ELF64 小端")
    machine = struct.unpack_from("<H", data, 18)[0]
    phoff = struct.unpack_from("<Q", data, 0x20)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    aligns, interp, dynamic = set(), None, None
    for i in range(phnum):
        p_type = struct.unpack_from("<I", data, phoff + i * phentsize)[0]
        p_offset, _, _, p_filesz = struct.unpack_from("<QQQQ", data, phoff + i * phentsize + 8)
        if p_type == 1:  # PT_LOAD
            aligns.add(struct.unpack_from("<Q", data, phoff + i * phentsize + 48)[0])
        elif p_type == 3:  # PT_INTERP
            interp = data[p_offset:p_offset + p_filesz].rstrip(b"\0").decode()
        elif p_type == 2:  # PT_DYNAMIC
            dynamic = (p_offset, p_filesz)
    needed, runpath, strings_at = [], None, None
    for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
        tag, value = struct.unpack_from("<qQ", data, pos)
        if tag == 5:
            strings_at = value
        if tag == 0:
            break
    if strings_at is not None:
        for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
            tag, value = struct.unpack_from("<qQ", data, pos)
            if tag == 0:
                break
            if tag in (1, 15, 29):
                end = data.index(b"\0", strings_at + value)
                text = data[strings_at + value:end].decode()
                if tag == 1:
                    needed.append(text)
                else:
                    runpath = text
    return {"machine": machine, "interp": interp, "aligns": aligns, "needed": needed, "runpath": runpath}


def check_elf(path):
    """产物的硬要求：arm64、系统的加载器、16KB 对齐、只依赖系统库、不写任何搜索路径、里面没有别的路径。"""
    report = elf_report(path)
    where = Path(path).name
    if report["machine"] != 183:
        raise SystemExit(f"{where} 不是 arm64 的")
    if report["interp"] != "/system/bin/linker64":
        raise SystemExit(f"{where} 的加载器是 {report['interp']}，不是安卓的 /system/bin/linker64")
    if not report["aligns"] or min(report["aligns"]) < MIN_PAGE:
        raise SystemExit(f"{where} 的载入段对齐是 {sorted(hex(a) for a in report['aligns'])}，不到 16KB")
    extra = sorted(set(report["needed"]) - ALLOWED_NEEDED)
    if extra:
        raise SystemExit(f"{where} 依赖了不该依赖的库：{extra}（只许 {sorted(ALLOWED_NEEDED)}）")
    if report["runpath"]:
        raise SystemExit(f"{where} 里写死了库搜索路径 {report['runpath']}")
    data = Path(path).read_bytes()
    for bad in (b"com.termux", b"/data/data/com.termux", b"\0/bin/sh\0", b"/Users/", b"/private/"):
        if bad in data:
            raise SystemExit(f"{where} 里有一段不该有的路径：{bad!r}")
    if SHELL_PATH.encode() + b"\0" not in data:
        raise SystemExit(f"{where} 里没有编进默认 shell {SHELL_PATH}（git 跑别名、钩子那些要用它）")
    return report


def patch_sources(tree):
    """安卓没有线程取消：把两处调用包起来。已经打过的跳过。"""
    path = tree / "run-command.c"
    text = path.read_text(encoding="utf-8")
    for call in (
        '\tCHECK_BUG(pthread_setcancelstate(PTHREAD_CANCEL_DISABLE, &as->cs),\n\t\t"disabling cancellation");\n',
        '\tCHECK_BUG(pthread_setcancelstate(as->cs, NULL),\n\t\t"re-enabling cancellation");\n',
    ):
        if text.count(call) != 1:
            if f"#ifndef __ANDROID__\n{call}" in text:
                continue  # 已经打过了
            raise SystemExit(f"run-command.c 里找不到要打补丁的那一处：{call.strip()[:50]}…（换 git 版本了？对着新源码改补丁）")
        text = text.replace(call, f"#ifndef __ANDROID__\n{call}#endif\n")
    path.write_text(text, encoding="utf-8")


def build(work):
    bin_dir = find_ndk()
    cc = bin_dir / f"aarch64-linux-android{API}-clang"
    tree = work / f"git-{GIT_VERSION}"
    if tree.exists():
        shutil.rmtree(tree)
    with tarfile.open(download(), "r:xz") as tar:
        tar.extractall(work)  # 源码包的校验值已经对过 kernel.org 的，里面的路径可信
    patch_sources(tree)
    # bionic 没有 libpthread / librt / libutil（都在 libc 里），git 的 Makefile 会去链它们：给三个空的外壳库。
    stubs = work / "stubs"
    stubs.mkdir(exist_ok=True)
    for name in ("pthread", "rt", "util"):
        run([bin_dir / "llvm-ar", "rcs", stubs / f"lib{name}.a"])
    env = dict(os.environ)
    env.pop("CFLAGS", None)
    env.pop("LDFLAGS", None)
    env.pop("CPPFLAGS", None)
    log(f"编译 git {GIT_VERSION}（NDK {NDK_VERSION}，api {API}）")
    # SHELL_PATH_CQ：编进程序的默认 shell（/system/bin/sh）。主机上没有这个文件，所以 Makefile 自己要用的 shell 另给（SHELL=/bin/sh）。
    run(
        ["make", "-j8", "git",
         f"CC={cc}", f"AR={bin_dir / 'llvm-ar'}", f"RANLIB={bin_dir / 'llvm-ranlib'}",
         "uname_S=Linux", "uname_M=aarch64",
         f"CFLAGS=-Os -Wall -fstack-protector-strong -D_FORTIFY_SOURCE=2 -ffile-prefix-map={tree}=/build -fmacro-prefix-map={tree}=/build",
         f"LDFLAGS=-L{stubs} -Wl,-z,max-page-size=16384 -Wl,--build-id=none",
         "NO_OPENSSL=1", "NO_CURL=1", "NO_PERL=1", "NO_PYTHON=1", "NO_TCLTK=1", "NO_GETTEXT=1", "NO_ICONV=1", "NO_RUST=1",
         "NO_INSTALL_HARDLINKS=1", "INSTALL_SYMLINKS=1", "NO_NSEC=1", "NO_UNIX_SOCKETS=1", "NO_LIBPCRE=1", "NO_LIBPCRE2=1",
         "SHELL=/bin/sh", f'SHELL_PATH_CQ="{SHELL_PATH}"', f'SHELL_PATH_CQ_SQ="{SHELL_PATH}"',
         "DEFAULT_PAGER=cat", "DEFAULT_EDITOR=vi",
         "CSPRNG_METHOD=arc4random", "prefix=/usr/local"],
        env=env, cwd=tree,
    )
    out = work / "libzcgit.so"
    run([bin_dir / "llvm-strip", "-o", out, tree / "git"])
    return tree, out


def write_scripts_and_templates(tree):
    """git 自带的脚本（解释器行换成安卓的 sh，占位符按「没有 gettext」填掉）和 init 用的模板。"""
    GIT_CORE.mkdir(parents=True, exist_ok=True)
    outputs = []
    for source, name in SCRIPTS:
        text = (tree / source).read_text(encoding="utf-8")
        text = text.replace("@USE_GETTEXT_SCHEME@", "").replace("@LOCALEDIR@", "").replace("@GIT_HTML_PATH@", "").replace("@DIFF@", "diff")
        lines = text.split("\n")
        if lines[0].startswith("#!"):
            lines[0] = f"#!{SHELL_PATH}"
        target = GIT_CORE / name
        target.write_text("\n".join(lines), encoding="utf-8")
        outputs.append(target)
    templates = GIT_CORE / "templates"
    if templates.exists():
        shutil.rmtree(templates)
    shutil.copytree(tree / "templates", templates)
    # hook 样例的解释器行也换成安卓的 sh：用户照着样例写钩子，写成 #!/bin/sh 在这里是跑不起来的。
    for sample in sorted((templates / "hooks").glob("*.sample")):
        data = sample.read_bytes()
        if data.startswith(b"#!/bin/sh"):
            sample.write_bytes(f"#!{SHELL_PATH}".encode() + data[len(b"#!/bin/sh"):])
    outputs.append(templates)
    return outputs


def write_sources(outputs, git_sha):
    lines = [
        "# 这一版 git 是哪来的、怎么编的（由 tools/build-git.py 生成，不要手改）",
        "",
        f"- 源码：git {GIT_VERSION}，{TARBALL}，sha256 {TARBALL_SHA256}",
        "  （kernel.org 公布的 sha256sums.asc 里的那一行；下载后核对过）",
        f"- 许可证：GPL-2.0-only（git 自己的许可证；只提供二进制的话要附上源码的获取方式，就是上面这个地址和校验值）",
        f"- 编译：NDK {NDK_VERSION} 的 clang（aarch64-linux-android{API}），-Os，载入段按 16KB 对齐（-Wl,-z,max-page-size=16384）",
        "- 关掉的：openssl、curl、perl、python、tcl/tk、gettext、iconv、rust、unix socket、pcre（所以 git grep -P 用不了）",
        "- 默认 shell：/system/bin/sh；默认编辑器 vi、默认分页器 cat（安卓上没有 /bin/sh、没有 less）",
        "- 随机数：系统自带的 arc4random（不编 openssl，所以不用它的）",
        "- 补丁只有一处：run-command.c 里两处「线程取消」的调用包在 #ifndef __ANDROID__ 里（安卓的 libc 没有这组函数）",
        "- 这个目录里 git-remote-https、git-remote-http（两个入口脚本）和 git-remote-https.mjs（实现）是本项目自己写的，不由脚本生成",
        "",
        "产物的 sha256：",
    ]
    for path in outputs:
        if path.is_dir():
            for file in sorted(p for p in path.rglob("*") if p.is_file()):
                lines.append(f"{file_sha256(file)}  {file.relative_to(ROOT)}")
        else:
            lines.append(f"{file_sha256(path)}  {path.relative_to(ROOT)}")
    lines.append(f"{git_sha}  android/prebuilts/jniLibs/arm64-v8a/libzcgit.so")
    SOURCES.write_text("\n".join(lines) + "\n", encoding="utf-8")


def install(out, outputs):
    JNIBS.mkdir(parents=True, exist_ok=True)
    target = JNIBS / "libzcgit.so"
    shutil.copyfile(out, target)
    os.chmod(target, 0o755)
    # 安装库目录的校验清单（android/prebuilts/jniLibs/SHA256SUMS.txt）：照另外两个取工具的脚本的做法，
    # 把目录里现有的每一个 .so 都重新记一遍（它们每次都是整份重写，所以这里也整份写，谁后跑谁补全）。
    lines = [f"{file_sha256(path)}  {path.name}" for path in sorted(JNIBS.glob("*.so"))]
    (JNIBS.parent / "SHA256SUMS.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return target


def check():
    """核对仓库里的产物：都在、和 SOURCES.txt 记的校验值一致、ELF 的硬要求都满足。"""
    if not SOURCES.exists():
        raise SystemExit("没有 engine/git-core/SOURCES.txt：先跑 python3 -I tools/build-git.py")
    recorded = {}
    for line in SOURCES.read_text(encoding="utf-8").splitlines():
        match = re.match(r"^([0-9a-f]{64})  (.+)$", line)
        if match:
            recorded[match.group(2)] = match.group(1)
    if not recorded:
        raise SystemExit("SOURCES.txt 里一行校验值都没有")
    for rel, digest in sorted(recorded.items()):
        path = ROOT / rel
        if not path.exists():
            raise SystemExit(f"{rel} 不在（有人删了？跑 python3 -I tools/build-git.py 重新生成）")
        if file_sha256(path) != digest:
            raise SystemExit(f"{rel} 和 SOURCES.txt 里记的校验值对不上")
    report = check_elf(JNIBS / "libzcgit.so")
    log(f"ok：git {GIT_VERSION} 的产物都在、校验值一致；依赖 {report['needed']}，载入段对齐 {sorted(hex(a) for a in report['aligns'])}")


def main():
    parser = argparse.ArgumentParser(description="给 App 编一份自己的 git")
    parser.add_argument("--check", action="store_true", help="只核对仓库里的产物，不下载也不编")
    options = parser.parse_args()
    if options.check:
        check()
        return
    work = CACHE / "work"
    work.mkdir(parents=True, exist_ok=True)
    tree, out = build(work)
    outputs = write_scripts_and_templates(tree)
    target = install(out, outputs)
    report = check_elf(target)
    write_sources(outputs, file_sha256(target))
    log(f"完成：{target.relative_to(ROOT)}（{target.stat().st_size} 字节，依赖 {report['needed']}）")
    log("接着：把 tools/build-git.py --check 跑一遍，再重打引擎包（engine/git-core/ 要进引擎包）")


if __name__ == "__main__":
    main()
