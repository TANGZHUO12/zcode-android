#!/usr/bin/env python3
# 给自带的 bash 打一处二进制补丁：让它不去调那个会被安卓直接杀掉的 faccessat2。
#
# 自带的 bash 是 Alpine 的 bash-static 5.2.15（musl 1.2.3 静态链接）。它判断「一个文件能不能执行」时走
# musl 的 faccessat()，而 musl 1.2.3 的 faccessat() 一看带标志位（这里是 AT_EACCESS）就先发 439 号系统调用
# faccessat2。安卓对 App 进程的系统调用过滤不认识 439，直接把进程杀掉（SIGSYS）：整个 bash 没有任何输出地消失。
# 受影响的操作：按 PATH 找命令（裸写 ls、cat、head…）、[[ -x ]] / [ -r ] / [ -w ]、type、command -v。
# 系统自带的 toybox、mksh 用的是 48 号 faccessat，不受影响——所以只有自带的 bash 有这个毛病。
# （2026-12-05 在 P26 的 App 进程里逐项对照实测，见 docs/02「三条铁律」第 2 条。）
#
# 补丁：faccessat() 里「带标志位 → 去发 439」的那条分支，改成跳到「内核不支持 439 时的退路」，也就是 musl
# 在 5.8 以前的老内核上本来就走的那段：真实/有效的 uid、gid 相同就发 48 号，不同才另起子进程代查。
# 只改一条指令的 4 个字节，bash 的行为等同于运行在一台不支持 faccessat2 的机器上。
#
#   python3 tools/patch-bash.py            打补丁；已经打过就什么都不做
#   python3 tools/patch-bash.py --check    只检查：是补丁版返回 0，否则返回 1
#
# 输入 prebuilts/bash/bash-linux-aarch64 是原版，不要动；输出 android/prebuilts/jniLibs/arm64-v8a/libbash.so。
# 两个文件的 sha256 都写死在下面。换新版 bash 时原版的指纹对不上，脚本会拒绝：先按 docs/02 的办法重新反汇编，
# 确认那条指令还在、前后文对得上，再改这里和 tools/test-bash-patch.cjs。
#
# 下面的指令都是 ARM64 的 32 位指令字，按整数写（和 objdump -d 显示的一样）；文件里是小端。
import hashlib
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PRISTINE = ROOT / "prebuilts" / "bash" / "bash-linux-aarch64"
PATCHED = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a" / "libbash.so"

PRISTINE_SHA256 = "8877ad33344af461ed801066322fd9a7808cd73e4e81087da228e32e8fad54ca"
PATCHED_SHA256 = "4583fc2c1366c3677a372c952ceecf5d4d2cb03b6038f760a970b1bf67fb37de"

# musl 的 faccessat() 开头：flag 不为 0 就去试 faccessat2；flag 为 0 的调用直接发 48 号，不受补丁影响。
BRANCH_VADDR = 0x4BB080
BRANCH_WORD = 0x350001A3  # cbnz w3, 0x4bb0b4
# 0x4bb0ec 是「faccessat2 的返回值是 -ENOSYS」时跳去的那段退路。把分支的目标从 0x4bb0b4 换成它。
FALLBACK_VADDR = 0x4BB0EC
# 周围必须还是分析过的那段代码，否则说明换了别的二进制。
CONTEXT = {
    0x4BB0C4: 0xD28036E8,  # mov x8, #439
    0x4BB0CC: 0x3100981F,  # cmn w0, #38（-ENOSYS）
    0x4BB0E0: 0x54000060,  # b.eq 往后 3 条指令，正好是 0x4bb0ec
}


def die(message):
    sys.exit("patch-bash: " + message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_offset(image, vaddr):
    """虚拟地址 → 文件偏移（按程序头里可加载的段去找）。"""
    if image[:4] != b"\x7fELF" or image[4] != 2 or image[5] != 1:
        die("不是 64 位小端的 ELF：" + str(PRISTINE))
    phoff = int.from_bytes(image[0x20:0x28], "little")
    phentsize = int.from_bytes(image[0x36:0x38], "little")
    phnum = int.from_bytes(image[0x38:0x3A], "little")
    for index in range(phnum):
        header = image[phoff + index * phentsize: phoff + (index + 1) * phentsize]
        if int.from_bytes(header[0:4], "little") != 1:  # 只要 PT_LOAD
            continue
        offset = int.from_bytes(header[8:16], "little")
        base = int.from_bytes(header[16:24], "little")
        size = int.from_bytes(header[32:40], "little")
        if base <= vaddr < base + size:
            return offset + (vaddr - base)
    die("虚拟地址 0x%x 不在任何可加载的段里" % vaddr)


def instruction(image, vaddr):
    at = file_offset(image, vaddr)
    return int.from_bytes(image[at:at + 4], "little")


def new_branch_word():
    """cbnz w3, <退路>：ARM64 的 CBZ/CBNZ（32 位寄存器）操作码是 0x34000000/0x35000000，偏移以指令为单位放在第 5–23 位。"""
    distance = (FALLBACK_VADDR - BRANCH_VADDR) >> 2
    if not 0 <= distance < (1 << 19):
        die("跳转距离超出 cbnz 能表示的范围")
    return 0x35000000 | (distance << 5) | 3


def build():
    image = PRISTINE.read_bytes()
    if sha256(image) != PRISTINE_SHA256:
        die("原版 bash 的指纹和记录的不一样，拒绝打补丁：" + str(PRISTINE))
    for vaddr, expected in CONTEXT.items():
        if instruction(image, vaddr) != expected:
            die("0x%x 处的指令和记录的不一样，这已经不是分析过的那个二进制" % vaddr)
    if instruction(image, BRANCH_VADDR) != BRANCH_WORD:
        die("0x%x 处不是预期的那条 cbnz" % BRANCH_VADDR)
    at = file_offset(image, BRANCH_VADDR)
    patched = image[:at] + new_branch_word().to_bytes(4, "little") + image[at + 4:]
    if sha256(patched) != PATCHED_SHA256:
        die("打出来的指纹和记录的不一样（%s），先核对再继续" % sha256(patched))
    return patched


def main():
    if sys.argv[1:] == ["--check"]:
        current = PATCHED.read_bytes() if PATCHED.exists() else b""
        if sha256(current) == PATCHED_SHA256:
            print("patch-bash: libbash.so 是补丁版")
            return
        if current == PRISTINE.read_bytes():
            die("libbash.so 还是原版（会调 faccessat2，裸命令会让 bash 被杀）：跑一次 python3 tools/patch-bash.py")
        die("libbash.so 既不是补丁版也不是原版，先查清楚它是什么：" + sha256(current))
    if sys.argv[1:]:
        die("不认识的参数 " + " ".join(sys.argv[1:]))
    if PATCHED.exists() and sha256(PATCHED.read_bytes()) == PATCHED_SHA256:
        print("patch-bash: libbash.so 已经是补丁版，不用动")
        return
    PATCHED.parent.mkdir(parents=True, exist_ok=True)
    temporary = PATCHED.with_name(PATCHED.name + ".tmp")
    temporary.write_bytes(build())
    os.chmod(temporary, 0o755)
    os.replace(temporary, PATCHED)
    print("patch-bash: 已打补丁 → " + str(PATCHED.relative_to(ROOT)))


if __name__ == "__main__":
    main()
