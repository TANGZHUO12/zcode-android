#!/usr/bin/env python3
"""测试用 GCC 16.2.0 驱动 / 链接计划模型（仅主机测试，绝不进 APK、不替代真机 GCC 执行）。

为什么有这个模型：
  Mac 不能执行随包 Android arm64 的 libzcgcc.so（PT_INTERP=/system/bin/linker64）。
  本模型不靠手写字符串断言，而是直接从只读的 android/prebuilts/jniLibs/arm64-v8a/libzcgcc.so 提取：
    1. sanitizer_opts 表（ELF 动态重定位解析 + 32 字节 struct：name、64 位 flag、len、can_recover、can_trap）；
    2. 二进制内的 cc1 spec（含 %{mandroid-version-min=*: -D...=%*} 与 %e 禁止手改 __ANDROID_API__ 宏）、
       LINK_SPEC（%:version-compare(... mandroid-version-min= ...)）和 link_command_spec（-lasan/-lubsan 等条件）。
  再按上游 GCC 16.2.0 opts.cc / gcc.cc 的已知语义执行：
    - libiberty buildargv/expandargv 风格的 @响应文件展开（引号、反斜杠、空白、嵌套 @，含深度上限）；
    - linux-android 驱动的 extra-options 钩子（已在 libzcgcc.so 0x139a04 反汇编核对：扫描每个
      -mandroid-version-min= 的值，必须恰好是 10–99 两位数字，否则 invalid platform version；若用户没给，
      才读 ro.build.version.sdk 并追加到选项尾部，属性读不到时回落 "29"）；
    - parse_sanitizer_options / process_options 的 flag_sanitize 与 flag_sanitize_trap 独立掩码规则与错误诊断；
    - spec 的 %{...} 条件展开（%* 重复展开规则、%< 移除开关、%:sanitize(...) 与 %:version-compare(...)）。

可两种用法：
  A. 作为库 import：compute_plan(argv, device_sdk="34", gcc_so_path=...) -> dict（纯内存算参数与链接计划）。
  B. 作为可执行假驱动脚本（用于原生 libzcwrap.so 的 execv、shell gcc/g++ 函数或 CMake zc-gcc/zc-g++ 夹具）：
       python3 -I gcc-driver-model.py [argv...]
     环境变量：
       GCC_MODEL_GCC_SO                 libzcgcc.so 路径（默认按仓库相对位置推导）
       GCC_MODEL_DEVICE_SDK             模拟 ro.build.version.sdk（默认 "34"）
       GCC_MODEL_LOG                    每次调用追加一行 JSON（记录 rawArgv / plan / rc 等）
       GCC_MODEL_FAIL_MISSING_RUNTIME   默认 "1"：链接计划需要 -lubsan/-lasan 等运行库时模拟 libzcld 链接失败（exit 1）；
                                        "0" 或出现 -### 时不报链接失败（-### 与真实 GCC 一样只打印计划并退出 0）。
  为让 CMake 4.5.2 在主机完成编译器识别 / ABI 探测 / Ninja 生成，-E / -v / --version / -c 还模仿测试桩写出
  CMake 需要的 INFO 标记和对象文件；这不代表真实 GCC 编译行为，只服务参数与链接计划链路测试。
"""
import json
import os
import re
import struct
import sys

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEFAULT_GCC_SO = os.path.join(REPO_ROOT, "android", "prebuilts", "jniLibs", "arm64-v8a", "libzcgcc.so")

PREFIX_MIN = "mandroid-version-min="
OPT_MIN = "-mandroid-version-min="
UNDEF_NONDEFAULT = (1 << 15) | (1 << 16) | (1 << 23)  # float-divide, float-cast, bounds-strict（值用二进制表核对）


def _c_string(data, off):
    end = data.index(b"\x00", off)
    return data[off:end].decode("utf-8", "replace")


def load_binary_facts(gcc_so_path=DEFAULT_GCC_SO):
    """从真实 libzcgcc.so 解析 sanitizer_opts 和三条关键 spec 字符串（只读）。"""
    with open(gcc_so_path, "rb") as f:
        data = f.read()
    if data[:4] != b"\x7fELF":
        raise ValueError("libzcgcc.so 不是 ELF")

    e_phoff = struct.unpack_from("<Q", data, 32)[0]
    e_phentsize, e_phnum = struct.unpack_from("<HH", data, 54)
    segs = []
    dyn_off = None
    for i in range(e_phnum):
        p_type, _fl, p_off, p_va, _pa, p_filesz, _ms, _al = struct.unpack_from("<IIQQQQQQ", data, e_phoff + i * e_phentsize)
        if p_type == 1:
            segs.append((p_va, p_off, p_filesz))
        elif p_type == 2:
            dyn_off = p_off

    def va2off(va):
        for v, o, sz in segs:
            if v <= va < v + sz:
                return o + (va - v)
        return None

    rela_off = rela_sz = None
    j = dyn_off
    while True:
        tag, val = struct.unpack_from("<QQ", data, j)
        j += 16
        if tag == 0:
            break
        if tag == 7:
            rela_off = va2off(val)
        elif tag == 8:
            rela_sz = val

    patch = {}
    for k in range(0, rela_sz, 24):
        r_off, _r_info, r_add = struct.unpack_from("<QQq", data, rela_off + k)
        t = va2off(r_off)
        if t is not None:
            patch[t] = r_add

    # 直接定位首项 "address"（特征：name="address"、flag=3(SANITIZE_ADDRESS|SANITIZE_USER_ADDRESS)、len=7、recover=1、trap=0）。
    entries = []
    for t, val in patch.items():
        noff0 = va2off(val) if val else None
        if noff0 is None or data[noff0:noff0 + 8] != b"address\x00":
            continue
        if struct.unpack_from("<Q", data, t + 8)[0] != 3 or data[t + 16] != 7 or data[t + 24] != 1 or data[t + 25] != 0:
            continue
        cur = t
        while len(entries) < 64:
            name_ptr = patch.get(cur, 0)
            noff = va2off(name_ptr) if name_ptr else None
            if noff is None:
                break
            name = _c_string(data, noff)
            flag, = struct.unpack_from("<Q", data, cur + 8)
            nlen, = struct.unpack_from("<Q", data, cur + 16)
            can_recover = data[cur + 24]
            can_trap = data[cur + 25]
            if nlen != len(name):
                break
            entries.append({
                "name": name,
                "flag": flag,
                "can_recover": bool(can_recover),
                "can_trap": bool(can_trap),
            })
            cur += 32
        if entries and entries[0]["name"] == "address":
            break

    by_name = {e["name"]: e for e in entries}
    for required in ("undefined", "address", "vptr", "float-divide-by-zero", "all"):
        if required not in by_name:
            raise ValueError("sanitizer_opts 解析失败，缺 " + required)
    # 上游 flag-types.h 常量与表里项核对：undefined 掩码必须等于 SANITIZE_UNDEFINED（含 VPTR 位）。
    expected_undef = 0
    for bit in (5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 21, 22, 24, 25):
        expected_undef |= 1 << bit
    if by_name["undefined"]["flag"] != expected_undef or by_name["all"]["flag"] != 0xFFFFFFFFFFFFFFFF:
        raise ValueError("sanitizer_opts 掩码与上游 SANITIZE_UNDEFINED / all 不一致")

    def find_spec(needle):
        pos = data.find(needle)
        if pos < 0:
            raise ValueError("驱动里找不到 spec 片段：" + repr(needle))
        start = data.rfind(b"\x00", 0, pos) + 1
        return data[start:data.index(b"\x00", pos)].decode("utf-8", "replace")

    cc1_spec = find_spec(b"mandroid-version-min=*: -D __ANDROID_MIN_SDK_VERSION__=")
    link_spec = find_spec(b"--pack-dyn-relocs=android+relr")
    link_command_spec = find_spec(b"%{%:sanitize(undefined):")

    if b"ro.build.version.sdk" not in data or b"invalid platform version: %qs" not in data:
        raise ValueError("libzcgcc.so 不含预期的 Android 版本钩子字符串")

    return {
        "sanitizer_opts": entries,
        "by_name": by_name,
        "cc1_spec": cc1_spec,
        "link_spec": link_spec,
        "link_command_spec": link_command_spec,
        "undef_group_mask": expected_undef | UNDEF_NONDEFAULT,
        "user_address_flag": 1 << 1,
        "address_flag": 1,
        "hwaddress_user_flag": 1 << 29,
        "thread_flag": 1 << 3,
        "leak_flag": 1 << 4,
        "memtag_stack_flag": 1 << 32,
        "vptr_flag": 1 << 22,
        "kernel_address_flag": 1 << 2,
        "user_hwaddress_flag": 1 << 29,
        "kernel_hwaddress_flag": 1 << 30,
    }


# ── libiberty buildargv / expandargv 风格的响应文件解析 ─────────────────────────

def parse_rsp_text(text):
    args = []
    cur = []
    in_tok = False
    quote = None
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        i += 1
        if quote is None:
            if c.isspace():
                if in_tok:
                    args.append("".join(cur))
                    cur = []
                    in_tok = False
            elif c in ("'", '"'):
                in_tok = True
                quote = c
            elif c == "\\":
                in_tok = True
                if i < n:
                    cur.append(text[i])
                    i += 1
            else:
                in_tok = True
                cur.append(c)
        else:
            if c == quote:
                quote = None
            elif c == "\\" and quote == '"' and i < n:
                cur.append(text[i])
                i += 1
            else:
                cur.append(c)
    if in_tok:
        args.append("".join(cur))
    return args


def expand_response_files(argv, depth=0):
    if depth > 32:
        raise RuntimeError("嵌套响应文件超过驱动上限")
    out = []
    for arg in argv:
        if len(arg) > 1 and arg[0] == "@" and not arg.startswith("@@"):
            with open(arg[1:], "r", encoding="utf-8", errors="replace") as f:
                sub = parse_rsp_text(f.read())
            out.extend(expand_response_files(sub, depth + 1))
        else:
            out.append(arg)
    return out


# ── 上游 opts.cc 的 parse_sanitizer_options / process_options 对应模型 ──────────

class DriverError(Exception):
    pass


def parse_sanitizer_list(arg, value, code, flags, facts):
    """逐条实现 opts.cc parse_sanitizer_options（flags 为 Python 64 位整数掩码）。"""
    opts = facts["by_name"]
    all_mask = 0xFFFFFFFFFFFFFFFF
    for part in arg.split(","):
        if not part:
            continue
        entry = opts.get(part)
        if entry is None:
            suffix = "no-" if not value else ""
            kind = {0: "sanitize", 1: "sanitize-recover", 2: "sanitize-trap"}[code]
            raise DriverError(f"unrecognized argument to '-f{suffix}{kind}=' option: {part}")
        flag = entry["flag"]
        if value and flag == all_mask:
            if code == 0:
                raise DriverError("'-fsanitize=all' option is not valid")
            elif code == 1:
                flags |= ~(0) & all_mask  # recover 的 all 分支（只用于防御，链接计划不依赖 recover）
            else:
                flags |= (facts["by_name"]["undefined"]["flag"] | UNDEF_NONDEFAULT)
        elif value:
            if code == 2 and flag == facts["vptr_flag"]:
                raise DriverError(f"'-fsanitize-trap={part}' is not supported")
            flags |= flag
        else:
            flags &= ~flag & all_mask
            # 上游保留 SANITIZE_ADDRESS 的特殊规则（-fsanitize=address -fno-sanitize=kernel-address 不清 address 总位）
            kernel_user = (1 << 2) | (1 << 1)  # SANITIZE_KERNEL_ADDRESS | SANITIZE_USER_ADDRESS
            if flags & kernel_user:
                flags |= facts["address_flag"]
    return flags


def apply_sanitizer_args(argv, facts):
    sanitize = 0
    trap = 0
    recover = 0
    opts = facts["by_name"]
    all_mask = 0xFFFFFFFFFFFFFFFF
    for arg in argv:
        if not arg.startswith("-f"):
            continue
        if arg.startswith("-fsanitize="):
            sanitize = parse_sanitizer_list(arg[len("-fsanitize="):], 1, 0, sanitize, facts)
        elif arg.startswith("-fno-sanitize="):
            sanitize = parse_sanitizer_list(arg[len("-fno-sanitize="):], 0, 0, sanitize, facts)
        elif arg.startswith("-fsanitize-trap="):
            trap = parse_sanitizer_list(arg[len("-fsanitize-trap="):], 1, 2, trap, facts)
        elif arg.startswith("-fno-sanitize-trap="):
            trap = parse_sanitizer_list(arg[len("-fno-sanitize-trap="):], 0, 2, trap, facts)
        elif arg.startswith("-fsanitize-recover="):
            recover = parse_sanitizer_list(arg[len("-fsanitize-recover="):], 1, 1, recover, facts)
        elif arg.startswith("-fno-sanitize-recover="):
            recover = parse_sanitizer_list(arg[len("-fno-sanitize-recover="):], 0, 1, recover, facts)
        elif arg == "-fsanitize-undefined-trap-on-error":
            trap |= opts["undefined"]["flag"]
        elif arg == "-fno-sanitize-undefined-trap-on-error":
            trap &= ~opts["undefined"]["flag"] & all_mask
    # process_options 的 recover / trap 合法性检查（行号对应 opts.cc 1363–1379）。
    for e in facts["sanitizer_opts"]:
        if (recover & e["flag"]) and not e["can_recover"]:
            raise DriverError(f"'-fsanitize-recover={e['name']}' is not supported")
    for e in facts["sanitizer_opts"]:
        if (trap & e["flag"]) and not e["can_trap"] and e["flag"] != facts["vptr_flag"]:
            raise DriverError(f"'-fsanitize-trap={e['name']}' is not supported")
    return sanitize, trap


# ── spec 子集求值（直接跑二进制里的 cc1 / LINK_SPEC / link_command_spec）──────────

def compare_version(a, b):
    def chunks(s):
        return [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", s) if x != ""]
    ca, cb = chunks(a), chunks(b)
    for x, y in zip(ca, cb):
        if x == y:
            continue
        if isinstance(x, int) and isinstance(y, int):
            return -1 if x < y else 1
        return -1 if str(x) < str(y) else 1
    if len(ca) == len(cb):
        return 0
    return -1 if len(ca) < len(cb) else 1


def find_matching(s, start, open_c, close_c):
    depth = 0
    i = start
    while i < len(s):
        if s.startswith("%{", i):
            depth += 1
            i += 2
            continue
        c = s[i]
        if c == open_c:
            depth += 1
        elif c == close_c:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise DriverError(f"spec 括号不配对：位置 {start}")


def split_top_level(s, sep):
    parts = []
    start = 0
    depth_brace = 0
    depth_paren = 0
    i = 0
    while i < len(s):
        if s.startswith("%{", i):
            depth_brace += 1
            i += 2
            continue
        c = s[i]
        if c == "{":
            depth_brace += 1
        elif c == "}":
            depth_brace -= 1
        elif c == "(":
            depth_paren += 1
        elif c == ")":
            depth_paren -= 1
        elif c == sep and depth_brace == 0 and depth_paren == 0:
            parts.append(s[start:i])
            start = i + 1
        i += 1
    parts.append(s[start:])
    return parts


def call_spec_func(name, raw_args, ctx):
    args = [eval_spec(a, ctx)[0].strip() for a in raw_args]
    argv = [a for a in args if a != ""]
    facts = ctx["facts"]
    fs = ctx["sanitize"]
    ft = ctx["trap"]
    if name == "sanitize":
        which = argv[0] if argv else ""
        if which == "address":
            return "" if (fs & facts["user_address_flag"]) else None
        if which == "hwaddress":
            return "" if (fs & facts["user_hwaddress_flag"]) else None
        if which == "thread":
            return "" if (fs & facts["thread_flag"]) else None
        if which == "leak":
            mask = facts["address_flag"] | facts["leak_flag"] | facts["thread_flag"]
            return "" if ((fs & mask) == facts["leak_flag"]) else None
        if which == "undefined":
            mask = facts["undef_group_mask"]
            return "" if (fs & (~ft & 0xFFFFFFFFFFFFFFFF) & mask) else None
        if which in ("kernel-address", "kernel-hwaddress", "memtag-stack"):
            if which == "memtag-stack":
                return "" if (fs & facts["memtag_stack_flag"]) else None
            bit = facts["kernel_address_flag"] if which == "kernel-address" else (1 << 30)
            return "" if (fs & bit) else None
        return None
    if name == "version-compare":
        if len(argv) < 3:
            raise DriverError("version-compare 参数不足")
        nargs = 2 if len(argv[0]) >= 2 and argv[0][1] in ("<", ">") and argv[0][0] != "!" else 1
        switch_name = argv[nargs + 1]
        slen = len(switch_name)
        val = None
        for part1, live in ctx["switches"]:
            if live and part1.startswith(switch_name):
                val = part1[slen:]
        switch_missing = val is None
        if switch_missing:
            c1 = c2 = -1
        else:
            c1 = compare_version(val, argv[1])
            c2 = compare_version(val, argv[2]) if nargs == 2 else -1
        op = argv[0]
        if op == ">=":
            matched = c1 >= 0
        elif op == "!<":
            matched = c1 >= 0 or switch_missing
        elif op == "<":
            matched = c1 < 0
        elif op == "!>":
            matched = c1 < 0 or switch_missing
        elif op == "><":
            matched = c1 >= 0 and c2 < 0
        elif op == "<>":
            matched = c1 < 0 or c2 >= 0
        else:
            matched = False
            # gcc.cc 的 !> 定义是 comp1 < 0 || switch_value == NULL（当 switch 存在时 switch_value 非 NULL -> comp1 < 0）。
            # !< 同理是 comp1 >= 0（开关不存在时 '!' 分支按 gcc.cc 为 comp1>=0 || NULL；我们的测试开关均存在）。
            if val is None:
                matched = op in ("!<",)
        return argv[nargs + 2] if matched else None
    if name in ("is_local_not_armv8_base", "include", "gt"):
        if name == "include":
            return ""
        return None
    return None


def eval_func_call(s, pos, ctx):
    """s[pos] 是 ':'（紧跟在 '%' 后）：解析 :name(args) 并返回 (文本或 None, 新位置, 是否函数命中)。"""
    i = pos + 1
    start = i
    while i < len(s) and (s[i].isalnum() or s[i] == "-" or s[i] == "_"):
        i += 1
    name = s[start:i]
    raw_args = []
    if i < len(s) and s[i] == "(":
        end = find_matching(s, i, "(", ")")
        inside = s[i + 1:end]
        raw_args = split_top_level(inside, " ") if inside.strip() else []
        raw_args = [a for a in raw_args if a.strip()]
        # 保留内部含空格的 %{...} 参数完整性（split_top_level 对空格已在嵌套层级忽略）
        i = end + 1
    res = call_spec_func(name, raw_args, ctx)
    return res, i


def match_switch_cond(cond, ctx):
    cond = cond.strip()
    if cond.startswith("%:"):
        res, _ = eval_func_call(cond, 1, ctx)
        return (res is not None), []
    # 支持 | 分隔（如 mno-android|tno-android-cc 或 static-libubsan|static）
    alts = split_top_level(cond, "|")
    all_matches = []
    any_ok = False
    for alt in alts:
        alt = alt.strip()
        if not alt:
            continue
        neg = alt.startswith("!")
        if neg:
            alt = alt[1:].strip()
        # 文件后缀条件 .c 等（本测试链接场景只关心输入文件有无对应后缀）
        if alt.startswith("."):
            ok = any(s.lower().endswith(alt.lower()) for s in ctx["infiles"])
            matches = []
        else:
            matches = []
            if "*" in alt:
                prefix = alt.split("*", 1)[0]
                for part1, live in ctx["switches"]:
                    if live and part1.startswith(prefix):
                        matches.append(part1[len(prefix):])
                ok = len(matches) > 0
            else:
                ok = any(live and part1 == alt for part1, live in ctx["switches"])
        if neg:
            ok = not ok
            matches = []
        if ok:
            any_ok = True
            all_matches.extend(matches)
    return any_ok, all_matches


def eval_cond_block(inner, ctx):
    clauses = split_top_level(inner, ";")
    for clause in clauses:
        if not clause.strip():
            continue
        # 找顶层冒号（跳过 %{...} 与 %:fn(...)）
        colon = -1
        depth_b = 0
        depth_p = 0
        i = 0
        while i < len(clause):
            if clause.startswith("%{", i):
                depth_b += 1
                i += 2
                continue
            c = clause[i]
            if c == "{":
                depth_b += 1
            elif c == "}":
                depth_b -= 1
            elif c == "(":
                depth_p += 1
            elif c == ")":
                depth_p -= 1
            elif c == ":" and depth_b == 0 and depth_p == 0 and not (i > 0 and clause[i - 1] == "%"):
                # 跳过 %:fn 里的冒号，只把条件与正文之间的顶层冒号当分隔符
                colon = i
                break
            i += 1
        if colon < 0:
            # %{S} 形式：开关存在则回显开关本身
            ok, _ = match_switch_cond(clause, ctx)
            if ok:
                name = clause.strip().lstrip("!")
                for part1, live in ctx["switches"]:
                    if live and (part1 == name or (name.endswith("*") and part1.startswith(name[:-1]))):
                        return "-" + part1 + " "
            continue
        cond_str = clause[:colon]
        body = clause[colon + 1:]
        cond_str_stripped = cond_str.strip()
        if cond_str_stripped == "":
            return eval_spec(body, ctx)[0]
        ok, matches = match_switch_cond(cond_str, ctx)
        if not ok:
            continue
        if "%*" in body and not cond_str_stripped.startswith("%:") and "*" in cond_str_stripped and "*" in cond_str_stripped.split(":")[0]:
            out = []
            saved_star = ctx.get("star", "")
            for m in matches:
                ctx["star"] = m
                out.append(eval_spec(body, ctx)[0])
            ctx["star"] = saved_star
            return " ".join(out)
        return eval_spec(body, ctx)[0]
    return ""


def eval_spec(s, ctx):
    out = []
    i = 0
    n = len(s)
    while i < n:
        c = s[i]
        if c != "%":
            out.append(c)
            i += 1
            continue
        if i + 1 >= n:
            break
        nxt = s[i + 1]
        if nxt == "{":
            end = find_matching(s, i + 1, "{", "}")
            inner = s[i + 2:end]
            out.append(eval_cond_block(inner, ctx))
            i = end + 1
        elif nxt == ":":
            res, new_i = eval_func_call(s, i + 1, ctx)
            if res is not None:
                out.append(res)
            i = new_i
        elif nxt == "(":
            end = find_matching(s, i + 1, "(", ")")
            # 具名 spec 引用不展开（link_libubsan / linker 等不影响我们关心的 -lubsan 与 mandroid 标志是否出现）
            i = end + 1
        elif nxt == "*":
            out.append(ctx.get("star", ""))
            i += 2
        elif nxt in ("<", ">"):
            j = i + 2
            while j < n and not s[j].isspace() and s[j] not in ("}", ";", ":"):
                j += 1
            target = s[i + 2:j]
            prefix = target.rstrip("*")
            new_switches = []
            for part1, live in ctx["switches"]:
                hit = part1.startswith(prefix) if target.endswith("*") else part1 == prefix
                if hit and nxt == "<":
                    new_switches.append((part1, False))
                else:
                    new_switches.append((part1, live))
            ctx["switches"] = new_switches
            i = j
        elif nxt == "e":
            msg = s[i + 2:].strip()
            ctx["errors"].append(msg)
            return "".join(out), i + n
        elif nxt == "@":
            if i + 2 < n and s[i + 2] == "{":
                end = find_matching(s, i + 2, "{", "}")
                i = end + 1
            else:
                i += 2
        else:
            i += 2
    return "".join(out), n


# ── Android 驱动 extra-options 钩子（按 libzcgcc.so 0x139a04 反汇编逻辑）──────────

def android_version_min_hook(expanded_argv, device_sdk):
    """返回附加的选项（可能为空），或对不合法的显式/属性版本抛 DriverError。"""
    found_arg = None
    for arg in expanded_argv:
        if arg.startswith(OPT_MIN):
            val = arg[len(OPT_MIN):]
            if len(val) != 2 or not ("1" <= val[0] <= "9") or not ("0" <= val[1] <= "9"):
                raise DriverError(f"invalid platform version: '{val}'")
            found_arg = val  # 继续扫描后续项，后续项若非法同样报错（与反汇编一致）
    if found_arg is not None:
        return []
    prop = device_sdk if device_sdk else "29"
    if len(prop) != 2 or not ("1" <= prop[0] <= "9") or not ("0" <= prop[1] <= "9"):
        raise DriverError(f"invalid platform version: '{prop}'")
    return [OPT_MIN + prop]


def compute_plan(raw_argv, device_sdk="34", gcc_so_path=DEFAULT_GCC_SO, fail_missing_runtime=True):
    facts = load_binary_facts(gcc_so_path)
    raw_argv = list(raw_argv)
    try:
        expanded = expand_response_files(raw_argv)
        added = android_version_min_hook(expanded, device_sdk)
        effective_argv = expanded + added
        sanitize, trap = apply_sanitizer_args(effective_argv, facts)
    except DriverError as exc:
        return {
            "ok": False,
            "stage": "driver-option-check",
            "error": str(exc),
            "rc": 1,
            "rawArgv": raw_argv,
        }

    switches = [(a[1:], True) for a in effective_argv if a.startswith("-") and len(a) > 1]
    infiles = [a for a in effective_argv if not a.startswith("-")]
    ctx = {
        "facts": facts,
        "switches": switches,
        "infiles": infiles,
        "sanitize": sanitize,
        "trap": trap,
        "errors": [],
        "star": "",
    }
    cc1_out = eval_spec(facts["cc1_spec"], ctx)[0]
    if ctx["errors"]:
        return {
            "ok": False,
            "stage": "cc1-spec-error",
            "error": "; ".join(ctx["errors"]),
            "rc": 1,
            "rawArgv": raw_argv,
            "expandedArgv": effective_argv,
        }

    min_matches = []
    for part1, live in ctx["switches"]:
        if live and part1.startswith(PREFIX_MIN):
            min_matches.append(part1[len(PREFIX_MIN):])
    api_min = min_matches[-1] if min_matches else None
    min_def_count = cc1_out.count("-D __ANDROID_MIN_SDK_VERSION__=")

    # 链接行（link_command_spec + LINK_SPEC）展开：
    # 构造一组模拟链接参数，保证 -lubsan 等条件项和 mandroid-version-min 的 version-compare 都能真实参与。
    link_switches = list(switches)
    link_argv_for_switch_list = [a for a in effective_argv]
    link_ctx = {
        "facts": facts,
        "switches": link_switches,
        "infiles": infiles,
        "sanitize": sanitize,
        "trap": trap,
        "errors": [],
        "star": "",
    }
    link_cmd_out = eval_spec(facts["link_command_spec"], link_ctx)[0]
    link_out = eval_spec(facts["link_spec"], link_ctx)[0]
    link_tokens = (link_cmd_out + " " + link_out).split()
    sanitizer_libs = [t for t in link_tokens if t in ("-lubsan", "-lasan", "-lhwasan", "-ltsan", "-llsan")]
    # 去重保持出现顺序
    seen = set()
    sanitizer_libs = [x for x in sanitizer_libs if not (x in seen or seen.add(x))]
    api_linker_tokens = [
        t for t in link_tokens
        if t in ("separate-code", "--rosegment", "--no-rosegment", "--pack-dyn-relocs=android",
                 "--use-android-relr-tags", "--pack-dyn-relocs=android+relr")
    ]

    is_syntax_only = any(a in ("-###", "-fsyntax-only", "-E", "--version", "-dumpmachine", "-dumpversion") for a in effective_argv)
    is_compile_only = "-c" in effective_argv or "-S" in effective_argv
    links = not (is_syntax_only or is_compile_only)
    needs_missing_runtime = links and bool(sanitizer_libs)

    plan = {
        "ok": True,
        "rc": 0,
        "rawArgv": raw_argv,
        "expandedArgv": effective_argv,
        "apiMin": api_min,
        "apiMinOptionCount": len(min_matches),
        "minSdkMacroDefCount": min_def_count,
        "androidApiMacro": api_min,
        "cc1Macros": [tok for tok in cc1_out.split() if tok.startswith("-D") or tok.startswith("__ANDROID")],
        "sanitizeFlag": sanitize,
        "trapFlag": trap,
        "linkLibraries": sanitizer_libs,
        "linkerApiTokens": api_linker_tokens,
        "links": links,
        "linkPlanWouldLinkSanitizerRuntime": needs_missing_runtime,
    }

    if "-###" in effective_argv:
        plan["dashDashDash"] = True
        return plan

    if needs_missing_runtime and fail_missing_runtime:
        lib = sanitizer_libs[0]
        plan["ok"] = False
        plan["rc"] = 1
        plan["stage"] = "link"
        plan["error"] = f"libzcld.so: cannot find {lib}: No such file or directory\n"
    return plan


# ── 可执行模式（模拟 files/bin/gcc、g++、libzcgcc.so、libzcgpp.so、zc-gcc 等入口）──

def _write_file(path, text, executable=False):
    if not path or path == "-":
        return
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    if executable:
        try:
            os.chmod(path, 0o755)
        except OSError:
            pass


def run_as_fake_compiler(argv, plan, gcc_so_path, prog_name):
    """CMake 4.5.2 识别 / 预处理 / 编译 / 链接文件产物模拟（与参数与链接计划结果一致）。"""
    out = None
    mf = None
    mt = None
    sources = []
    objects = []
    libs = []
    is_e = False
    is_dm = False
    is_c = False
    verbose = False
    sysroot = ""
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("-o", "-MF", "-MT", "-isystem", "-I", "-include", "-imacros", "-idirafter", "-iquote", "-x", "-L", "-u", "-T", "-B"):
            if i + 1 < len(argv):
                v = argv[i + 1]
                if a == "-o":
                    out = v
                elif a == "-MF":
                    mf = v
                elif a == "-MT":
                    mt = v
                i += 2
                continue
        if a.startswith("--sysroot="):
            sysroot = a.split("=", 1)[1]
        elif a in ("-c", "-S"):
            is_c = True
        elif a == "-E":
            is_e = True
        elif a == "-dM":
            is_dm = True
        elif a == "-v":
            verbose = True
        elif a.startswith("-o") and len(a) > 2:
            out = a[2:]
        elif not a.startswith("-") and not a.startswith("@"):
            low = a.lower()
            if low.endswith((".c", ".cc", ".cpp", ".cxx", ".s", ".i")):
                sources.append(a)
            elif low.endswith(".o"):
                objects.append(a)
            elif low.endswith((".a", ".so")):
                libs.append(a)
        i += 1

    is_cxx = ("++" in prog_name) or ("cpp" in prog_name) or ("gpp" in prog_name) or any(s.endswith((".cpp", ".cc", ".cxx")) for s in sources) or os.environ.get("GCC_MODEL_IS_CXX") == "1"

    if os.environ.get("GCC_MODEL_IS_AR") == "1":
        arc = next((a for a in argv if a.endswith(".a")), None)
        if arc:
            chunks = []
            for obj in argv[argv.index(arc) + 1:]:
                if obj.endswith(".o"):
                    try:
                        with open(obj, "r", encoding="utf-8", errors="replace") as fh:
                            chunks.append(fh.read())
                    except OSError:
                        pass
            _write_file(arc, "\n".join(chunks) + "\n")
        return 0

    if "--version" in argv:
        print(("g++" if is_cxx else "gcc") + " (GCC) 16.2.0 (driver-model)")
        return 0
    if "-dumpmachine" in argv:
        print("aarch64-linux-android")
        return 0
    if "-dumpversion" in argv:
        print("16.2.0")
        return 0
    if "-print-sysroot" in argv:
        print(sysroot)
        return 0
    for a in argv:
        if a.startswith("-print-file-name=") or a.startswith("-print-prog-name="):
            print(a.split("=", 1)[1])
            return 0
        if a == "-print-search-dirs":
            print("install: /nonexistent\nexpand: /nonexistent\nprograms: =/nonexistent\n")
            return 0

    def content_for(path):
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                text = f.read()
        except OSError:
            text = ""
        base = os.path.basename(path)
        chunks = []
        if "CompilerId" in base or "info_compiler" in text:
            chunks.append("INFO:compiler[GNU]\nINFO:platform[Linux]\nINFO:arch[]\nINFO:compiler_version[16.2.0]\nINFO:standard_default[17]\nINFO:extensions_default[ON]\n")
        if "ABI" in base or "info_sizeof_dptr" in text:
            chunks.append("INFO:sizeof_dptr[8]\nINFO:byte_order[LITTLE_ENDIAN]\nINFO:abi[ELF]\n")
        chunks.append(text)
        return "\n".join(chunks)

    if is_e:
        if is_dm:
            api = plan.get("androidApiMacro") or "29"
            lines = [
                "#define __GNUC__ 16", "#define __GNUC_MINOR__ 2", "#define __GNUC_PATCHLEVEL__ 0",
                "#define __linux__ 1", "#define __ANDROID__ 1", "#define __aarch64__ 1", "#define __SIZEOF_POINTER__ 8",
                f"#define __ANDROID_API__ {api}",
                f"#define __ANDROID_MIN_SDK_VERSION__ {api}",
            ]
            if is_cxx:
                lines.append("#define __cplusplus 201703L")
            text = "\n".join(lines) + "\n"
        else:
            text = "".join(content_for(s) for s in sources)
        _write_file(out, text) if out and out != "-" else sys.stdout.write(text)
        return 0

    if verbose:
        sys.stderr.write("Using built-in specs.\nTarget: aarch64-linux-android\ngcc version 16.2.0 (GCC)\n")

    if not plan.get("ok"):
        sys.stderr.write("gcc: error: " + plan.get("error", "driver failed") + "\n")
        return int(plan.get("rc", 1))

    parts = [content_for(s) for s in sources]
    for pth in objects + libs:
        try:
            with open(pth, "r", encoding="utf-8", errors="replace") as f:
                parts.append(f.read())
        except OSError:
            pass
    # 把每次编译/链接关键参数写进产物文本，便于链接计划测试追踪（同时也写 JSON 日志）。
    parts.append("ARGS:" + json.dumps(argv))

    if is_c:
        if not sources:
            return 0
        output = out or (os.path.splitext(os.path.basename(sources[0]))[0] + ".o")
        if output == "-":
            sys.stdout.write("\n".join(parts))
        else:
            _write_file(output, "\n".join(parts))
        if mf:
            _write_file(mf, (mt or output) + ": " + " ".join(sources) + "\n")
        return 0

    output = out or "a.out"
    _write_file(output, "\n".join(parts) + "\n", executable=True)
    return 0


def main():
    argv = sys.argv[1:]
    gcc_so = os.environ.get("GCC_MODEL_GCC_SO") or DEFAULT_GCC_SO
    device_sdk = os.environ.get("GCC_MODEL_DEVICE_SDK", "34")
    fail_rt = os.environ.get("GCC_MODEL_FAIL_MISSING_RUNTIME", "1") != "0"
    plan = compute_plan(argv, device_sdk=device_sdk, gcc_so_path=gcc_so, fail_missing_runtime=fail_rt)

    log_path = os.environ.get("GCC_MODEL_LOG")
    if log_path:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps({"argv": argv, "plan": plan}, ensure_ascii=False) + "\n")
    out_json = os.environ.get("GCC_MODEL_OUT")
    if out_json:
        _write_file(out_json, json.dumps(plan, ensure_ascii=False, indent=2) + "\n")

    if "-###" in argv:
        for lib in plan.get("linkLibraries", []):
            sys.stderr.write(f"ld ... {lib}\n")
        for tok in plan.get("linkerApiTokens", []):
            sys.stderr.write(f"ld-flag {tok}\n")
        return 0

    prog_name = os.path.basename(sys.argv[0])
    return run_as_fake_compiler(argv, plan, gcc_so, prog_name)


if __name__ == "__main__":
    sys.exit(main())
