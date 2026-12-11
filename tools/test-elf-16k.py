#!/usr/bin/env python3
"""16KB 内存页的三样东西（zcode_runner 的启动兜底 + tools/build-gfortran-wheel.py 那个重编版）。

    python3 -I tools/test-elf-16k.py

背景：2026-12-11 在 16KB 模拟器上，Python 子进程一启动就 SIGSEGV、反复重启。原因是 numpy 依赖的 libgfortran：
RELRO 段的结尾不在 16KB 页边界上，安卓的加载器把 RELRO「碰到的每一页」都设成只读，它的 .data 正好在那一页里。
这里验三件事：
  1. 判定（_elf_load_problem）：按加载器的真实行为判——加载段对齐、偏移同余、RELRO 和可写数据共用一页。
  2. 兜底（_shared_lib_skip）：大页设备上不兼容的库不预加载，依赖它的（直接、间接）也不加载；依赖读不出来的往「不加载」倒。
     第一版这里有两个各自都足以让它失效的漏洞，都用测试钉住了：依赖名只读了字符串表的前 64KB；只看以 .so 结尾的文件。
  3. 仓库里那一份 libgfortran：从 GCC 4.9.4 源码重编、按 16KB 页对齐、导出 openblas 要的 11 个符号，核对能发现被换掉。

测试用的 ELF 是现拼的（只有程序头，不能真的加载）。本机 ~/.zcode-android/samples-16k/ 里如果有从设备上拉下来的
真库（libgfortran.so.3、libopenblas.so 等），会另外拿真文件对一遍；没有就打印「跳过」。
"""
import importlib.util
import io
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "android" / "app" / "src" / "main" / "python"))
import zcode_runner as r  # noqa: E402

_spec = importlib.util.spec_from_file_location("build_gfortran_wheel", HERE / "build-gfortran-wheel.py")
fix = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fix)

SAMPLES = Path.home() / ".zcode-android" / "samples-16k"
BIG, SMALL = 16384, 4096
DATA_OFFSET = 0x20000  # 数据段在文件里的位置（16KB 对齐）
SLIDE = 0x100000  # 虚拟地址 = 文件偏移 + 这么多：对 4KB / 16KB / 64KB 的页都同余
PT_GNU_RELRO = 0x6474E552

passed = 0


def test(name, body):
    global passed
    body()
    passed += 1


def make_elf(align=BIG, relro=None, needed=(), soname=None, pad=0, strsz=True, dynamic=True, beyond=False, no_strtab=False, shift=0, bss=0):
    """拼一个最小的 64 位小端 ELF：代码段（只读可执行）+ 数据段（可写，动态段和字符串表都在里面）。只给判定函数看。

    align      加载段的对齐               relro      (数据段内的偏移, 长度)：GNU_RELRO 段，不给就没有
    needed     依赖的库名                 soname     自己的库名
    pad        字符串表开头先放多少字节填充（让依赖名排到 64KB 之后）
    strsz      动态段里给不给 DT_STRSZ     dynamic    给不给 PT_DYNAMIC
    beyond     加一个指到字符串表外面的 DT_NEEDED（读不全）
    no_strtab  有 DT_NEEDED 却不给 DT_STRTAB
    shift      数据段的虚拟地址再往后挪这么多（造「偏移和地址不同余」）
    bss        数据段内存内比文件内多出来的字节
    """
    strings = bytearray(b"\0" + b"x" * pad)
    offsets = []
    for name in list(needed) + ([soname] if soname else []):
        offsets.append(len(strings))
        strings += name.encode() + b"\0"
    entries = [(1, offsets[index]) for index in range(len(needed))]
    if beyond:
        entries.append((1, len(strings) + 500))
    if soname:
        entries.append((14, offsets[-1]))
    dynamic_length = 16 * (len(entries) + (0 if no_strtab else 1) + (1 if strsz else 0) + 1)
    data_vaddr = SLIDE + DATA_OFFSET + shift
    if not no_strtab:
        entries.append((5, data_vaddr + dynamic_length))
    if strsz:
        entries.append((10, len(strings)))
    entries.append((0, 0))
    dynamic_part = b"".join(struct.pack("<qQ", tag, value) for tag, value in entries)
    data_length = dynamic_length + len(strings)
    headers = [
        (1, 5, 0, SLIDE, SLIDE, DATA_OFFSET, DATA_OFFSET, align),  # 代码段：可读可执行
        (1, 6, DATA_OFFSET, data_vaddr, data_vaddr, data_length, data_length + bss, align),  # 数据段：可读可写
    ]
    if dynamic:
        headers.append((2, 6, DATA_OFFSET, data_vaddr, data_vaddr, dynamic_length, dynamic_length, 8))
    if relro is not None:
        offset, length = relro
        headers.append((PT_GNU_RELRO, 4, DATA_OFFSET + offset, data_vaddr + offset, data_vaddr + offset, length, length, 1))
    table = b"".join(struct.pack("<IIQQQQQQ", *header) for header in headers)
    head = struct.pack("<16sHHIQQQIHHHHHH", b"\x7fELF\x02\x01\x01" + b"\0" * 9, 3, 183, 1, SLIDE, 64, 0, 0, 64, 56, len(headers), 64, 0, 0)
    return head + table + b"\0" * (DATA_OFFSET - 64 - len(table)) + dynamic_part + bytes(strings)


def data_length(**options):
    """make_elf(**options) 的数据段有多长（给「RELRO 正好覆盖整段」那几个例子算边界）。"""
    options.pop("relro", None)
    return len(make_elf(**options)) - DATA_OFFSET


TWO_DEPS = ["libc.so", "libm.so"]
# libgfortran 的样子：数据段从 0x120000 起，RELRO 从段首到页中间，后面还有可写数据。
# npm 那三个原生包的样子：RELRO 正好覆盖整个数据段（结尾照样落在页中间）。
FORTRAN = dict(relro=(0, 0x3000), pad=0x4000)
WHOLE_LENGTH = data_length(needed=TWO_DEPS)

root = Path(tempfile.mkdtemp(prefix="zc-elf16k-"))
try:

    def write(name, data):
        path = root / name
        path.write_bytes(data)
        return str(path)

    # ── 1. 判定 ────────────────────────────────────────────────────────────────
    def check_problem():
        plain = write("plain.so", make_elf())
        assert r._elf_load_problem(plain, BIG) is None, "对齐 16KB、同余、没有 RELRO 的库不该被判有问题"
        assert r._elf_load_problem(plain, SMALL) is None
        low = write("low.so", make_elf(align=SMALL))
        assert "LOAD 段对齐 0x1000" in r._elf_load_problem(low, BIG)
        assert r._elf_load_problem(low, SMALL) is None, "4KB 页上对齐 0x1000 是合格的"
        assert "同余" in r._elf_load_problem(write("shift.so", make_elf(shift=0x1000)), BIG)
        assert r._elf_load_problem(write("text.so", b"not an elf at all"), BIG) is None, "不是 ELF 的不归这里管"
        assert r._elf_load_problem(write("short.so", b"\x7fELF\x02\x01"), BIG) is None
        assert r._elf_load_problem(str(root / "no-such-file.so"), BIG) is None, "读不到的文件也不归这里管"
    test("判定：加载段对齐和同余；不是 ELF、读不到的不归这里管", check_problem)

    def check_relro():
        fortran = write("fortran.so.3", make_elf(**FORTRAN))
        problem = r._elf_load_problem(fortran, BIG)
        assert problem and "RELRO" in problem, "RELRO 结尾在页中间、后面还有可写数据，16KB 页上要判有问题"
        assert r._elf_load_problem(fortran, SMALL) is None, "4KB 页上它是好的（RELRO 结尾正好在页边界）"
        whole = write("whole.node", make_elf(relro=(0, WHOLE_LENGTH), needed=TWO_DEPS))
        assert r._elf_load_problem(whole, BIG) is None, "RELRO 正好覆盖整个加载段：那一页里没有别的数据，合格"
        with_bss = write("bss.so", make_elf(relro=(0, WHOLE_LENGTH), needed=TWO_DEPS, bss=0x100))
        assert "RELRO" in r._elf_load_problem(with_bss, BIG), "RELRO 后面紧跟 .bss：那也是可写数据，要判有问题"
        aligned = write("aligned.so", make_elf(relro=(0, BIG), pad=0x5000))
        assert r._elf_load_problem(aligned, BIG) is None, "RELRO 结尾正好在 16KB 页边界：合格"
        before = write("before.so", make_elf(relro=(0x1000, 0x3000), pad=0x5000))
        assert "RELRO" in r._elf_load_problem(before, BIG), "RELRO 起点那一页里、它前面有可写数据：同样会被设成只读，要判有问题"
    test("判定：RELRO 和可写数据共用一页才算有问题（结尾、起点两头都看；正好覆盖整段的合格）", check_relro)

    # ── 2. 依赖关系 ────────────────────────────────────────────────────────────
    def check_dynamic():
        names = ["libm.so", "libgfortran.so.3", "libdl.so", "libc.so"]
        info = r._elf_dynamic(write("deps.so", make_elf(needed=names, soname="libopenblas.so")))
        assert info == {"needed": names, "soname": "libopenblas.so"}, info
        assert r._elf_dynamic(write("none.so", make_elf())) == {"needed": [], "soname": None}, "没有依赖是空集合，不是读不出来"
    test("依赖关系：几个依赖都读到、自己的库名也读到；没有依赖的是空集合", check_dynamic)

    def check_big_table():
        info = r._elf_dynamic(write("big.so", make_elf(needed=["libm.so", "libgfortran.so.3"], pad=70000, soname="libopenblas.so")))
        assert info == {"needed": ["libm.so", "libgfortran.so.3"], "soname": "libopenblas.so"}, "字符串表超过 64KB 时依赖名读丢了"
    test("依赖关系：字符串表超过 64KB 也读全（2026-12-11 的漏洞：libopenblas 的表有 78KB，对 libgfortran 的依赖被读丢）", check_big_table)

    def check_unreadable():
        cases = {
            "没有动态段": make_elf(dynamic=False),
            "依赖名指到字符串表外面": make_elf(needed=["libc.so"], beyond=True),
            "有依赖却没有字符串表的地址": make_elf(needed=["libc.so"], no_strtab=True),
            "不是 ELF": b"nope",
        }
        for label, data in cases.items():
            assert r._elf_dynamic(write("bad.so", data)) is None, f"{label}：读不出来要返回 None，不能当成没有依赖"
    test("依赖关系：读不出来返回 None（和「没有依赖」分开）", check_unreadable)

    # ── 3. 兜底：一批库里哪些不预加载 ──────────────────────────────────────────
    libs = root / "lib"
    libs.mkdir()

    def put(name, data):
        (libs / name).write_bytes(data)
        return name

    # 坏库的样子照着真的来：文件名 libbad.so.3——不以 .so 结尾，自己不会被加载，但依赖它的会被。
    bad = put("libbad.so.3", make_elf(relro=(0, 0x3000), pad=0x4000, soname="libbad.so.3"))
    dep = put("libdep.so", make_elf(needed=["libm.so", "libbad.so.3"], soname="libdep.so"))
    chain = put("libchain.so", make_elf(needed=["libdep.so"], soname="libchain.so"))
    # 文件名和 soname 不一样的坏库：依赖它的那一个写的是 soname。
    other = put("librenamed.so", make_elf(relro=(0, 0x3000), pad=0x4000, soname="libother.so.9"))
    put("libdep2.so", make_elf(needed=["libother.so.9"], soname="libdep2.so"))
    put("libgood.so", make_elf(needed=["libc.so", "libz.so.1"], soname="libgood.so"))
    unknown = put("libunknown.so", make_elf(dynamic=False))
    (libs / "pkgconfig").mkdir()
    (libs / "libfreetype.la").write_text("# 别的 wheel 会在同目录放这种文件\n")
    everything = sorted(os.listdir(libs))

    def check_skip():
        skip = r._shared_lib_skip(str(libs), BIG, everything)
        assert sorted(skip) == sorted([bad, dep, chain, other, "libdep2.so", unknown]), skip
        assert "RELRO" in skip[bad] and "RELRO" in skip[other]
        assert skip[dep] == "依赖了这次跳过的 libbad.so.3", "不以 .so 结尾的坏库也要算进来"
        assert skip["libdep2.so"] == "依赖了这次跳过的 libother.so.9", "依赖写的是它的 soname，文件名不一样也要对上"
        assert skip[chain] == "依赖了这次跳过的 libdep.so", "间接依赖也要跳过"
        assert "读不出来" in skip[unknown]
        assert r._shared_lib_skip(str(libs), SMALL, everything) == {}, "4KB 页上什么都不跳过"
    test("兜底：自己不兼容的、依赖它的（直接的、间接的、按 soname 依赖的）、依赖读不出来的都不预加载；好的、不是 ELF 的照常", check_skip)

    def check_unknown_kept():
        quiet = root / "quiet"
        quiet.mkdir()
        (quiet / "libgood.so").write_bytes(make_elf(needed=["libc.so"]))
        (quiet / "libunknown.so").write_bytes(make_elf(dynamic=False))
        assert r._shared_lib_skip(str(quiet), BIG, sorted(os.listdir(quiet))) == {}, "这一批里没有不兼容的库时，读不出依赖的不用跳过"
    test("兜底：没有不兼容的库时，依赖读不出来的照常加载", check_unknown_kept)

    # ── 4. 真文件（本机留着从 16KB 模拟器上拉下来的那几个）────────────────────────
    have_samples = (SAMPLES / "libgfortran.so.3").is_file()
    if have_samples:

        def check_real():
            names = sorted(os.listdir(SAMPLES))
            problem = r._elf_load_problem(str(SAMPLES / "libgfortran.so.3"), BIG)
            assert problem and "0x181ba0" in problem and "0x183000" in problem, problem
            assert r._elf_load_problem(str(SAMPLES / "libgfortran.so.3"), SMALL) is None
            for name in names:
                if name != "libgfortran.so.3":
                    assert r._elf_load_problem(str(SAMPLES / name), BIG) is None, f"{name} 不该被判有问题"
            assert r._elf_dynamic(str(SAMPLES / "libopenblas.so")) == {"needed": ["libm.so", "libgfortran.so.3", "libdl.so", "libc.so"], "soname": "libopenblas.so"}
            assert r._elf_dynamic(str(SAMPLES / "libc++_shared.so")) == {"needed": ["libc.so", "libm.so", "libdl.so"], "soname": "libc++_shared.so"}
            skip = r._shared_lib_skip(str(SAMPLES), BIG, names)
            assert sorted(skip) == ["libgfortran.so.3", "libopenblas.so"], skip
            assert r._shared_lib_skip(str(SAMPLES), SMALL, names) == {}
        test("真文件：从 16KB 模拟器上拉下来的 5 个库——只有 libgfortran 不兼容，openblas 因为依赖它跟着跳过", check_real)
    else:
        print("跳过：本机没有真样本（~/.zcode-android/samples-16k/）")

    # ── 5. 仓库里那一份 libgfortran：从 GCC 4.9.4 源码重编的 16KB 版 ─────────────────
    with zipfile.ZipFile(fix.TARGET) as archive:
        rebuilt_so = archive.read(fix.SO)
    relro = next(item for item in fix.segments(rebuilt_so) if item[0] == 0x6474E552)

    def check_wheel():
        problems = fix.inspect(fix.TARGET)
        assert problems == [], problems
        assert fix.WHEEL_NAME.endswith("-4.9-2-py3-none-android_21_arm64_v8a.whl"), "构建号要是 2，和上游的 0、补丁版的 1 分开"
        path = write("rebuilt.so.3", rebuilt_so)
        assert r._elf_load_problem(path, BIG) is None, "重编的那一份在 16KB 页上被判有问题"
        assert r._elf_load_problem(path, SMALL) is None
        assert len(rebuilt_so) == fix.SO_BYTES
    test("仓库里的 wheel 核对通过，里面的 libgfortran 在 4KB / 16KB 页上都合格", check_wheel)

    def check_layout():
        # 16KB 布局：三个 LOAD 都按 0x4000 对齐、偏移和地址同余、RELRO 结尾落在页边界上。
        loads = [item for item in fix.segments(rebuilt_so) if item[0] == 1]
        assert loads and all(item[5] >= BIG for item in loads), [hex(item[5]) for item in loads]
        assert all((item[2] - item[1]) % BIG == 0 for item in loads)
        end = relro[2] + relro[4]
        assert end % BIG == 0, f"RELRO 结尾 0x{end:x} 不在 16KB 页边界上"
        writable = [item for item in loads if item[2] <= relro[2] < item[2] + item[4]]
        assert writable, "找不到包含 RELRO 的可写段"
        # RELRO 之后多出来的内存是填充（.relro_padding），不是真正的可写数据：
        # 这个库经 --gc-sections 之后没有 .data / .bss，所以「构造函数写 .data」那种崩法在这里不存在。
        path = write("rebuilt-sections.so.3", rebuilt_so)
        sections = fix.readelf("-SW", path)
        assert ".relro_padding" in sections, "没有 .relro_padding：RELRO 结尾后面还有别的数据"
        for name in (".data", ".bss"):
            assert f"] {name} " not in sections, f"有 {name} 这一节：它在 RELRO 之外的可写数据里"
    test("16KB 布局：三段都按 0x4000 对齐、同余，RELRO 结尾在页边界上，可写数据全在 RELRO 里", check_layout)

    def check_symbols():
        # openblas 要的 11 个符号（3 个 GFORTRAN_1.0 + 8 个 GFORTRAN_C99_1.0），一个都不能少。
        exported = fix.symbols_of(rebuilt_so)
        assert exported is not None, "没有 llvm-readelf，没法核符号"
        for version, names in fix.EXPORTS.items():
            missing = sorted(set(names) - exported.get(version, set()))
            assert not missing, f"缺少 {version}：{missing}"
    test("导出的符号正好是 openblas 要的那 11 个（3 + 8 个数学 shim）", check_symbols)

    def check_notices():
        # 拿上游原版顶替、或者改坏一个字节，核对都要发现。
        sample = SAMPLES / "libgfortran.so.3"
        if sample.is_file():
            original = sample.read_bytes()
            assert r._elf_load_problem(write("original.so.3", original), BIG) is not None, "上游原版在 16KB 页上应当被判有问题"
            out = io.BytesIO()
            with zipfile.ZipFile(fix.TARGET) as source, zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as target:
                for info in source.infolist():
                    data = source.read(info.filename)
                    if info.filename == fix.SO:
                        data = original
                    elif info.filename == fix.INFO + "RECORD":
                        data = ("\n".join(line for line in data.decode("utf-8").splitlines() if not line.startswith(fix.SO + ","))
                                + "\n" + f"{fix.SO},{fix.record_hash(original)},{len(original)}\n").encode()
                    target.writestr(info, data)
            swapped = root / "original.whl"
            swapped.write_bytes(out.getvalue())
            problems = fix.inspect(swapped)
            assert any("sha256" in line or "对齐" in line or "RELRO" in line for line in problems), problems
        broken = root / "broken.whl"
        broken.write_bytes(fix.TARGET.read_bytes()[:100] + b"\x00" + fix.TARGET.read_bytes()[101:])
        assert fix.inspect(broken), "改坏一个字节也要报"
        assert fix.inspect(root / "nowhere"), "文件不在也要报"
    test("核对能发现「换回上游原版」和「文件被改坏」", check_notices)

    def check_cli():
        result = subprocess.run([sys.executable, "-I", str(HERE / "build-gfortran-wheel.py"), "--check"], capture_output=True, text=True)
        assert result.returncode == 0, result.stdout + result.stderr
    test("命令行的 --check 通过（出包脚本跑的就是它）", check_cli)

    def check_batch():
        if not (SAMPLES / "libopenblas.so").is_file():
            return
        mixed = root / "mixed"
        mixed.mkdir()
        for name in os.listdir(SAMPLES):
            if name != "libgfortran.so.3":  # 样本是只读的，这一个直接写重编的那份
                shutil.copy(SAMPLES / name, mixed / name)
        (mixed / "libgfortran.so.3").write_bytes(rebuilt_so)
        assert r._shared_lib_skip(str(mixed), BIG, sorted(os.listdir(mixed))) == {}, "换了重编版之后，16KB 页上不用跳过任何库"
        assert r._shared_lib_skip(str(mixed), SMALL, sorted(os.listdir(mixed))) == {}
    test("把重编版放回那一批库里，4KB / 16KB 页上一个都不用跳过", check_batch)

    def check_page_size():
        assert r.page_size() > 0, "页大小取不到"
    test("页大小取得到、是正数", check_page_size)
finally:
    shutil.rmtree(root, ignore_errors=True)

print(f"ok：{passed} 组检查全部通过（判定、依赖关系、启动兜底、libgfortran 的修法）")
