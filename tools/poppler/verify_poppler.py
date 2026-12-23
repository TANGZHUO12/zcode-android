#!/usr/bin/env python3
"""Offline preflight checks for Poppler prebuilts, source, patch, licenses and wiring.

    python3 -I -B tools/poppler/verify_poppler.py                 # full repository checks (incl. wrapper + wiring)
    python3 -I -B tools/poppler/verify_poppler.py --jni-dir DIR --skip-wrapper  # 兼容模式：指定 jni 目录 ELF（其余仍读仓库 prebuilts）

独立构建 / GPL 对应源码包产物验证（绝不固定读仓库 android/prebuilts/poppler、engine/out 或跟踪清单）：
    python3 -I -B tools/poppler/verify_poppler.py --out-dir OUT --source-dir RUNTIME --jni-dir JNI_DIR [--zip Z --manifest M --sha256 S]
    python3 -I -B tools/poppler/verify_poppler.py --stage WORK_OR_OUT_DIR [--jni-dir JNI_DIR] [--source-dir DIR] [--zip Z --manifest M]

独立模式按给定 runtime 源目录 + 固定归档重算 canonical zip/.sha256/.manifest.json，与实际给定文件逐字节核对，
再做实际 zip↔实际 manifest 交叉核对、fonts.dtd 非联网校验、许可全文检查和 jni-dir 下真实 ELF 检查。
Never executes target ELFs, never touches a device, never mutates repository files (temp files use system temp dir).
"""
import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# 防止加载 pack-poppler-runtime / poppler_licenses / elf_check 时在 tools/ 下写 __pycache__（配合子进程 -I -B）。
sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

import elf_check  # noqa: E402
import poppler_licenses  # noqa: E402
import safe_extract  # noqa: E402

PATCH_PATH = HERE / "patches" / "0001-zcode-poppler-data-env.patch"
LOCK_PATH = HERE / "sources.lock.json"
SOURCES_DIR = HERE / "sources"
DEFAULT_JNI = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"

_spec = importlib.util.spec_from_file_location("pack_poppler_runtime", ROOT / "tools" / "pack-poppler-runtime.py")
pack_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pack_mod)


def find_sysroot29(ndk_arg: str = None) -> Path:
    ndk = ndk_arg or os.environ.get("ANDROID_NDK_HOME") or os.environ.get("ANDROID_NDK_ROOT") or os.environ.get("ZCODE_NDK")
    if not ndk:
        local_props = ROOT / "android" / "local.properties"
        sdk_dir = None
        if local_props.is_file():
            for line in local_props.read_text(encoding="utf-8").splitlines():
                if line.startswith("sdk.dir="):
                    sdk_dir = line.split("=", 1)[1].strip()
                    break
        sdk_dir = sdk_dir or str(Path.home() / "Library" / "Android" / "sdk")
        ndk = str(Path(sdk_dir) / "ndk" / "27.2.12479018")
    ndk_path = Path(ndk).resolve()
    pre = "darwin-x86_64" if sys.platform == "darwin" else "linux-x86_64"
    return ndk_path / "toolchains" / "llvm" / "prebuilt" / pre / "sysroot" / "usr" / "lib" / "aarch64-linux-android" / "29"


def check_sources_and_patch() -> list:
    problems = []
    try:
        lock = poppler_licenses.load_lock(LOCK_PATH)
    except Exception as error:  # noqa: BLE001
        return [f"sources.lock.json 无效：{error}"]
    allowed_hosts = {"poppler.freedesktop.org", "download.savannah.gnu.org", "github.com", "www.freedesktop.org"}
    from urllib.parse import urlparse
    for entry in lock["archives"]:
        parsed = urlparse(entry["url"])
        if parsed.scheme != "https" or parsed.hostname not in allowed_hosts:
            problems.append(f"{entry['id']} URL 不在官方 HTTPS 域名白名单内：{entry['url']}")
        archive = SOURCES_DIR / entry["filename"]
        try:
            safe_extract.verify_archive(archive, entry["sha256"], entry["bytes"])
        except Exception as error:  # noqa: BLE001
            problems.append(str(error))
        if "signature" in entry:
            try:
                safe_extract.verify_archive(SOURCES_DIR / entry["signature"], entry["signatureSha256"], None)
            except Exception as error:  # noqa: BLE001
                problems.append(str(error))
            key = SOURCES_DIR / entry["releaseKey"]
            if key.is_symlink() or not key.is_file() or key.stat().st_size < 100:
                problems.append(f"发布公钥文件缺失或异常：{key}")

    # Only one clean Poppler patch may exist in the repository.
    patch_files = []
    for base in (ROOT / "tools", ROOT / "engine", ROOT / "android"):
        if base.is_dir():
            patch_files.extend(p for p in base.rglob("*.patch") if "poppler" in p.name.lower() or "poppler-data-env" in p.read_text(encoding="utf-8", errors="ignore")[:200])
    normalized = {p.resolve() for p in patch_files}
    if normalized != {PATCH_PATH.resolve()}:
        problems.append(f"Poppler 数据目录补丁必须只有一份干净副本 {PATCH_PATH}，实际 {sorted(str(p) for p in normalized)}")

    patch_text = PATCH_PATH.read_text(encoding="utf-8") if PATCH_PATH.is_file() else ""
    if "--- a/poppler/GlobalParams.cc\n" not in patch_text or "+++ b/poppler/GlobalParams.cc\n" not in patch_text:
        problems.append("补丁头不是干净的 a/poppler/GlobalParams.cc -> b/poppler/GlobalParams.cc")
    for bad in ("/Users/", "Poppler和sanitizer", "mac-tests", "ORIG_PREFIX", "PATCHED_REF"):
        if bad in patch_text:
            problems.append(f"补丁里残留现场路径/依赖标记：{bad}")

    # Dry-run and apply to pristine GlobalParams.cc extracted from the verified archive.
    poppler_entry = next(e for e in lock["archives"] if e["id"] == "poppler")
    try:
        gp = safe_extract.read_verified_member(
            SOURCES_DIR / poppler_entry["filename"], f"{poppler_entry['topDir']}/poppler/GlobalParams.cc",
            poppler_entry["sha256"], poppler_entry["bytes"], poppler_entry["topDir"],
        )
        tmp = Path(tempfile.mkdtemp(prefix="poppler-patch-check-")).resolve()
        try:
            (tmp / "poppler").mkdir()
            target = tmp / "poppler" / "GlobalParams.cc"
            target.write_bytes(gp)
            env = {"PATH": "/usr/bin:/bin", "HOME": str(tmp), "LC_ALL": "C"}
            r1 = subprocess.run(["/usr/bin/patch", "-p1", "--dry-run", "-t", "-i", str(PATCH_PATH)], cwd=str(tmp), env=env, capture_output=True, text=True, timeout=30)
            if r1.returncode != 0:
                problems.append(f"干净补丁在原始归档上 dry-run 失败：{r1.stderr or r1.stdout}")
            r2 = subprocess.run(["/usr/bin/patch", "-p1", "--forward", "--no-backup-if-mismatch", "-t", "-i", str(PATCH_PATH)], cwd=str(tmp), env=env, capture_output=True, text=True, timeout=30)
            if r2.returncode != 0:
                problems.append(f"干净补丁在原始归档上应用失败：{r2.stderr or r2.stdout}")
            patched = target.read_text(encoding="utf-8")
            if patched.count('std::getenv("ZCODE_POPPLER_DATA")') != 1:
                problems.append("补丁应用后应恰好有一处 ZCODE_POPPLER_DATA getenv")
            leftovers = [p.name for p in tmp.rglob("*") if p.suffix in (".orig", ".rej")]
            if leftovers:
                problems.append(f"补丁产生 .orig/.rej 文件：{leftovers}")
        finally:
            shutil.rmtree(str(tmp), ignore_errors=True)
    except Exception as error:  # noqa: BLE001
        problems.append(f"补丁归档验证异常：{error}")
    return problems


def check_fonts_dtd_and_licenses(source_dir: Path = None, zip_path: Path = None, sha_path: Path = None, manifest_path: Path = None, independent: bool = False) -> list:
    problems = []
    src_root = Path(source_dir) if source_dir is not None else (ROOT / "android" / "prebuilts" / "poppler")
    lock = poppler_licenses.load_lock(LOCK_PATH)
    if not independent and zip_path is None and sha_path is None and manifest_path is None:
        problems.extend(pack_mod.check())
    else:
        # 独立资产核对：完全以给定 source_dir 和固定归档为准重算 canonical 产物，不读仓库 prebuilts / engine/out / 跟踪清单。
        if zip_path is None or manifest_path is None:
            problems.append("独立核对必须能确定 --zip 与 --manifest（通常由 --out-dir 或 --stage 推出）")
        else:
            zp = Path(zip_path)
            sp = Path(sha_path) if sha_path is not None else (zp.parent / "poppler-runtime.sha256")
            mp = Path(manifest_path)
            try:
                zip_payload, manifest_payload, sha_payload, _entries = pack_mod.build_package(src_root, lock)
                problems.extend(pack_mod.verify_output_files(zp, sp, mp, zip_payload, manifest_payload, sha_payload))
            except SystemExit as error:
                problems.append(str(error))

    fonts_entry = next(e for e in lock["archives"] if e["id"] == "fontconfig")
    tmp = Path(tempfile.mkdtemp(prefix="poppler-dtd-check-")).resolve()
    try:
        dtd = safe_extract.read_verified_member(
            SOURCES_DIR / fonts_entry["filename"], f"{fonts_entry['topDir']}/fonts.dtd",
            fonts_entry["sha256"], fonts_entry["bytes"], fonts_entry["topDir"],
        )
        (tmp / "fonts.dtd").write_bytes(dtd)
        conf_path = src_root / "etc" / "fonts.conf"
        if not conf_path.is_file():
            problems.append(f"缺少 fonts.conf：{conf_path}")
            conf_raw = ""
        else:
            conf_raw = conf_path.read_text(encoding="utf-8")
        if conf_raw:
            local_xml = conf_raw.replace('SYSTEM "urn:fontconfig:fonts.dtd"', f'SYSTEM "{tmp / "fonts.dtd"}"')
            xml_path = tmp / "fonts.xml"
            xml_path.write_text(local_xml, encoding="utf-8")
            xmllint = "/usr/bin/xmllint" if Path("/usr/bin/xmllint").is_file() else shutil.which("xmllint")
            if not xmllint:
                problems.append("找不到 xmllint，无法做 fonts.dtd 非联网校验")
            else:
                r = subprocess.run([xmllint, "--nonet", "--noout", str(xml_path)], cwd=str(tmp), env={"PATH": "/usr/bin:/bin", "HOME": str(tmp), "TMPDIR": str(tmp), "LC_ALL": "C"}, capture_output=True, text=True, timeout=30)
                if r.returncode != 0 or r.stderr.strip():
                    problems.append(f"fonts.conf 未通过 fonts.dtd DTD 校验：rc={r.returncode} {r.stderr.strip()[:500]}")
    except Exception as error:  # noqa: BLE001
        problems.append(f"fonts.dtd 提取/校验异常：{error}")
    finally:
        shutil.rmtree(str(tmp), ignore_errors=True)

    lic_root = src_root / "licenses"
    expected_nonempty = list(poppler_licenses.REQUIRED_LICENSES)
    for rel in expected_nonempty:
        rel_under = rel[len("licenses/"):] if rel.startswith("licenses/") else rel
        p = lic_root / rel_under
        if p.is_symlink() or not p.is_file() or p.stat().st_size < 100:
            problems.append(f"许可文件缺失或过小：{p}")
    gpl2 = (lic_root / "poppler" / "COPYING").read_text(encoding="utf-8", errors="replace") if (lic_root / "poppler" / "COPYING").is_file() else ""
    gpl3 = (lic_root / "poppler" / "COPYING3").read_text(encoding="utf-8", errors="replace") if (lic_root / "poppler" / "COPYING3").is_file() else ""
    adobe = (lic_root / "poppler-data" / "COPYING.adobe").read_text(encoding="utf-8", errors="replace") if (lic_root / "poppler-data" / "COPYING.adobe").is_file() else ""
    if "GNU GENERAL PUBLIC LICENSE" not in gpl2 or "Version 2" not in gpl2:
        problems.append("licenses/poppler/COPYING 不是明确 GPL-2.0 全文")
    if "GNU GENERAL PUBLIC LICENSE" not in gpl3 or "Version 3" not in gpl3:
        problems.append("licenses/poppler/COPYING3 不是明确 GPL-3.0 全文")
    if len(adobe) < 500:
        problems.append("licenses/poppler-data/COPYING.adobe 缺失或非全文")
    sources_txt = (lic_root / "SOURCES.txt").read_text(encoding="utf-8") if (lic_root / "SOURCES.txt").is_file() else ""
    for e in lock["archives"]:
        if e["sha256"] not in sources_txt or e["url"] not in sources_txt:
            problems.append(f"licenses/SOURCES.txt 漏了 {e['id']} 的 URL 或 SHA-256")
    return problems


def _lex_kotlin(text: str):
    """返回 (code_only, literals)：code_only 与原文等长，把注释与字符串/字符字面量内容替换为空白（保留换行），
    使注释里的假守卫、字符串里的假标识符都不能骗过代码结构检查；literals 为 [(起始偏移, 字面量内容), ...]。"""
    n = len(text)
    out = list(text)
    literals = []
    i = 0
    block_depth = 0
    while i < n:
        if block_depth > 0:
            if text.startswith("/*", i):
                block_depth += 1
                out[i] = out[i + 1] = " "
                i += 2
            elif text.startswith("*/", i):
                block_depth -= 1
                out[i] = out[i + 1] = " "
                i += 2
            else:
                if text[i] != "\n":
                    out[i] = " "
                i += 1
            continue
        if text.startswith("//", i):
            while i < n and text[i] != "\n":
                out[i] = " "
                i += 1
            continue
        if text.startswith("/*", i):
            block_depth = 1
            out[i] = out[i + 1] = " "
            i += 2
            continue
        if text.startswith('"""', i):
            start = i + 3
            j = start
            while j < n and not text.startswith('"""', j):
                j += 1
            if j >= n:
                # 未闭合字符串：按到文件尾处理并留给外层 fail-closed 检查
                content = text[start:n]
                for k in range(i, n):
                    if out[k] != "\n":
                        out[k] = " "
                literals.append((i, content))
                i = n
            else:
                content = text[start:j]
                for k in range(i, j + 3):
                    if out[k] != "\n":
                        out[k] = " "
                literals.append((i, content))
                i = j + 3
            continue
        if text[i] == '"':
            j = i + 1
            while j < n and text[j] != '"':
                if text[j] == "\\" and j + 1 < n:
                    j += 2
                else:
                    j += 1
            end_content = min(j, n)
            content = text[i + 1:end_content]
            for k in range(i, min(j + 1, n)):
                if out[k] != "\n":
                    out[k] = " "
            literals.append((i, content))
            i = min(j + 1, n)
            continue
        if text[i] == "'":
            j = i + 1
            while j < n and text[j] != "'":
                if text[j] == "\\" and j + 1 < n:
                    j += 2
                else:
                    j += 1
            for k in range(i, min(j + 1, n)):
                if out[k] != "\n":
                    out[k] = " "
            i = min(j + 1, n)
            continue
        i += 1
    return "".join(out), literals


def _extract_kotlin_function_body(source: str, func_name: str):
    """按配平花括号提取函数体（跳过注释/字符串）；找不到或花括号不配平返回 None（fail-closed，绝不返回空串假绿）。"""
    m = re.search(r"\bfun\s+" + re.escape(func_name) + r"\s*\(", source)
    if not m:
        return None
    open_paren = source.index("(", m.start())
    # 用 _lex_kotlin 得到屏蔽了注释/字符串的等长代码串，再配平圆括号与花括号
    code_only, _ = _lex_kotlin(source[open_paren:])
    pdepth = 0
    close_paren = -1
    for idx, ch in enumerate(code_only):
        if ch == "(":
            pdepth += 1
        elif ch == ")":
            pdepth -= 1
            if pdepth == 0:
                close_paren = open_paren + idx
                break
    if close_paren < 0:
        return None
    tail_code = code_only[close_paren + 1 - open_paren:]
    m_tail = re.match(r"\s*(?::\s*[A-Za-z_][\w.<>?]*\s*)?\{", tail_code)
    if not m_tail:
        return None
    brace_start = close_paren + 1 + m_tail.end() - 1
    body_code = code_only[brace_start - open_paren:]
    bdepth = 0
    for idx, ch in enumerate(body_code):
        if ch == "{":
            bdepth += 1
        elif ch == "}":
            bdepth -= 1
            if bdepth == 0:
                end = brace_start + idx
                inner_code = code_only[brace_start + 1 - open_paren:end - open_paren]
                # 若提取到的“函数体”里又出现函数声明，说明原 linkTools 缺右花括号吞掉了后续函数：fail-closed。
                if re.search(r"\bfun\s+[A-Za-z_]\w*\s*\(", inner_code):
                    return None
                return source[brace_start + 1:end]
    return None


def _parse_poppler_tools(poppler_runtime_text: str):
    m = re.search(r"\b(?:val|var)\s+TOOLS\s*=\s*listOf\(([^)]*)\)", poppler_runtime_text)
    if not m:
        return None
    return re.findall(r'"([^"\n]+)"', m.group(1))


def check_link_tools_poppler(installer_text: str, poppler_runtime_text: str) -> list:
    """契约检查：非原子 linkTools 绝不创建/删除 Poppler 入口。

    实际代码在死链清理里用 PopplerRuntime.TOOLS 常量跳过 Poppler 三入口（不是小写字面量 "poppler"），因此：
      1. 从 PopplerRuntime.TOOLS 解析真实工具名单（并要求覆盖 pdftotext/pdftoppm/pdfinfo，fail-closed）；
      2. 配平花括号精确提取 linkTools 函数体，词法屏蔽注释与字符串内容（注释/字符串里的假守卫不算数）；
      3. 字符串字面量大小写无关精确检查：不得出现 poppler（任意大小写）或任何 Poppler 工具名子串
         （拦截 "PDFTOTEXT"、"libPopplerWrap.so"、"pdftotext" 等放进非原子 mapOf 或拼接）；
      4. 代码标识符检查：linkTools 里 PopplerRuntime 常量只允许出现在「死链清理循环开头、任何链接删除之前」
         的正向跳过守卫里（PopplerRuntime.TOOLS.contains(x.name) -> return@forEach/continue 或 x.name in ...）：
         禁止否定条件 (!)、禁止守卫写在删除之后、禁止守卫变量与循环变量不一致、禁止在 mapOf/symlink 等处
         引用 PopplerRuntime.TOOLS / WRAPPER_LIB / NATIVE_TOOL_LIBS 去建链接或删链接。
    """
    problems = []
    tools = _parse_poppler_tools(poppler_runtime_text or "")
    required_tools = {"pdftotext", "pdftoppm", "pdfinfo"}
    if not tools:
        return ["无法从 PopplerRuntime.kt 解析 PopplerRuntime.TOOLS 常量（fail closed）"]
    if not required_tools.issubset(set(tools)):
        problems.append(f"PopplerRuntime.TOOLS 未覆盖全部三个 Poppler 入口 {sorted(required_tools)}：实际 {tools}")

    link_body = _extract_kotlin_function_body(installer_text or "", "linkTools")
    if link_body is None or not link_body.strip():
        return problems + ["EngineInstaller.kt 无法可靠提取非空 linkTools 函数体（缺失或花括号不配平，fail closed）"]

    code_only, literals = _lex_kotlin(link_body)
    tool_names_lower = {t.lower() for t in tools} | required_tools

    # 3) 字面量大小写无关精确检查（对 code_only 中已屏蔽字面量的位置不影响，直接检查词法收集到的字面量）
    for _offset, content in literals:
        low = content.lower()
        bad_reasons = []
        if "poppler" in low:
            bad_reasons.append("包含 poppler（大小写无关）")
        hits = sorted(t for t in tool_names_lower if t in low)
        if hits:
            bad_reasons.append(f"包含 Poppler 工具名 {hits}")
        if bad_reasons:
            problems.append(
                f"linkTools 内字符串字面量 {content!r} 违规（{', '.join(bad_reasons)}）："
                "pdftotext/pdftoppm/pdfinfo 必须走 PopplerRuntimeInstaller 的 ToolchainLinks.replace 原子链接，不得放进非原子 linkTools"
            )

    # 4) 代码标识符检查（code_only 已去除注释与字符串字面量）
    guard_tail = r"\s*(?:\{\s*(?:return@forEach|continue)\s*\}|(?:return@forEach|continue)\b)"
    guard_patterns = [
        re.compile(
            r"if\s*\(\s*PopplerRuntime\s*\.\s*TOOLS\s*\.\s*contains\s*\(\s*([A-Za-z_]\w*)\.name\s*\)\s*\)" + guard_tail
        ),
        re.compile(
            r"if\s*\(\s*([A-Za-z_]\w*)\.name\s+in\s+PopplerRuntime\s*\.\s*TOOLS\s*\)" + guard_tail
        ),
    ]
    guards = []
    for pat in guard_patterns:
        for gm in pat.finditer(code_only):
            guards.append((gm.start(), gm.end(), gm.group(1)))

    masked = list(code_only)
    for s, e, _v in guards:
        for k in range(s, e):
            if masked[k] != "\n":
                masked[k] = " "
    remainder = "".join(masked)
    if re.search(r"\bPopplerRuntime\b", remainder):
        problems.append(
            "linkTools 在合法的 PopplerRuntime.TOOLS 跳过守卫之外引用了 PopplerRuntime 常量"
            "（不得用 PopplerRuntime.TOOLS / WRAPPER_LIB / NATIVE_TOOL_LIBS 建链接、拼路径或做其他处理）"
        )

    deletion_matches = list(re.finditer(
        r"(?:\.\s*delete\s*\(|\.\s*deleteRecursively\s*\(|\bOs\.delete\s*\(|\bFiles\.delete(?:IfExists)?\s*\()",
        code_only,
    ))
    if not deletion_matches:
        problems.append("linkTools 内未找到链接删除调用，无法核验 PopplerRuntime.TOOLS 跳过守卫位置（fail closed）")
    else:
        first_del = min(m.start() for m in deletion_matches)
        loop_re = re.compile(
            r"(?:\.\s*forEach\s*\{\s*|for\s*\(\s*)([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?\s*(?:->|\s+in\s+)"
        )
        loops_before_del = [lm for lm in loop_re.finditer(code_only, 0, first_del)]
        valid_position = False
        if loops_before_del:
            loop_m = loops_before_del[-1]
            loop_var = loop_m.group(1)
            for gs, ge, gvar in guards:
                if loop_m.end() <= gs < ge <= first_del and gvar == loop_var:
                    valid_position = True
                    break
        if not valid_position:
            problems.append(
                "linkTools 缺少位于死链清理循环内、且在第一次删除链接之前对 PopplerRuntime.TOOLS 的正向跳过守卫"
                "（要求 if (PopplerRuntime.TOOLS.contains(file.name)) return@forEach 或 if (file.name in PopplerRuntime.TOOLS) continue，"
                "不得加 ! 否定、不得放在删除之后或只对别的变量名生效）"
            )

    return problems


def catalog_contains_poppler(text):
    """只认真正的 CATALOG 条目，不把 description / 技能 / 路由说明里的命令名误判为外置工具。"""
    for name in ("pdftotext", "pdftoppm", "pdfinfo"):
        if re.search(rf'\b(?:name|id)\s*:\s*["\']{name}["\']', text):
            return True
        if re.search(rf'\bexecutable\s*:\s*["\'](?:bin/)?{name}["\']', text):
            return True
    return False


def check_wiring() -> list:
    problems = []
    def read(rel):
        p = ROOT / rel
        return p.read_text(encoding="utf-8") if p.is_file() else ""

    installer = read("android/app/src/main/java/com/tangzhuo/zcode/engine/EngineInstaller.kt")
    if "PopplerRuntimeInstaller.install(context)" not in installer:
        problems.append("EngineInstaller.install 未调用受控 PopplerRuntimeInstaller.install(context)")
    problems.extend(check_link_tools_poppler(
        installer,
        read("android/app/src/main/java/com/tangzhuo/zcode/engine/PopplerRuntime.kt"),
    ))

    for rel in ("android/app/src/main/java/com/tangzhuo/zcode/engine/EngineEnv.kt", "android/app/src/main/java/com/tangzhuo/zcode/engine/PythonHost.kt"):
        text = read(rel)
        for env_name in ("ZCODE_POPPLER_DATA", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "XDG_CACHE_HOME"):
            if env_name in text:
                problems.append(f"{Path(rel).name} 不得全局/注入环境变量 {env_name}")

    python_host = read("android/app/src/main/java/com/tangzhuo/zcode/engine/PythonHost.kt")
    if 'rule(File(app, "files/poppler").path, "deny")' not in python_host:
        problems.append("PythonHost.kt 未同步 files/poppler deny 规则")

    builtin_text = read("engine/cli/builtin-tools.mjs")
    if any(name in builtin_text for name in ("pdftotext", "pdftoppm", "pdfinfo")):
        problems.append("pdftotext/pdftoppm/pdfinfo 不得进入 zc-tool builtin 名单")
    for rel in ("engine/cli/state.mjs", "engine/cli/install.mjs"):
        text = read(rel)
        if catalog_contains_poppler(text):
            problems.append(f"{rel} 不得把 Poppler 加进外置 CLI 工具目录（不占外置名额）")
    if "poppler" in read("engine/project-deps.mjs").lower():
        problems.append("project-deps.mjs 不应把 Poppler/fontconfig 元数据缓存注册为项目依赖桶")
    guard_text = read("engine/file-guard.cjs")
    if "'files/poppler'" not in guard_text:
        problems.append("file-guard.cjs APP_PROTECTED_ROOTS 缺少 files/poppler")

    docs_skill = read("engine/skills/documents/SKILL.md")
    for needle in ("pdftotext", "pdftoppm", "pdfinfo", "cache/poppler-fontconfig", "返回 126"):
        if needle not in docs_skill:
            problems.append(f"documents 技能缺少 Poppler 契约说明：{needle}")
    for rel in ("engine/cli/skills/cli-ocr/SKILL.md", "engine/cli/skills/cli-latex/SKILL.md", "engine/cli/skills/cli-imagemagick/SKILL.md"):
        if "pdftoppm" not in read(rel) and "pdftotext" not in read(rel):
            problems.append(f"{rel} 缺少 Poppler 工作区交接说明")

    guard_c = read("tools/native/zcode-poppler-wrapper.c")
    # 地址空间限制改由 RSS 监督 + limit_hint + PR_SET_PDEATHSIG 兜底（RLIMIT_AS 会误伤 Poppler 正常虚拟映射，已移除）。
    for required in ("ZCODE_POPPLER_DATA", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "XDG_CACHE_HOME", "setpgid", "setrlimit", "RLIMIT_FSIZE", "limit_hint", "PR_SET_PDEATHSIG"):
        if required not in guard_c:
            problems.append(f"wrapper C 源码缺少必要机制标记：{required}")
    if "RLIMIT_AS" in guard_c:
        problems.append("wrapper C 源码不应再设置 RLIMIT_AS（已改 limit_hint + RSS 监督，避免误伤正常映射）")

    # Prebuilt wrapper fingerprint and jni manifest (Python 子进程统一 -I -B，不写字节码缓存)。
    r1 = subprocess.run(["bash", str(ROOT / "tools" / "build-native.sh"), "--check"], cwd=str(ROOT), env={"PATH": "/usr/bin:/bin", "HOME": str(ROOT / ".build")}, capture_output=True, text=True, timeout=60)
    if r1.returncode != 0:
        problems.append(f"build-native.sh --check 失败：{(r1.stderr or r1.stdout).strip()}")
    r2 = subprocess.run([sys.executable, "-I", "-B", str(ROOT / "tools" / "jni-manifest.py"), "--check"], cwd=str(ROOT), env={"PATH": "/usr/bin:/bin", "HOME": str(ROOT / ".build")}, capture_output=True, text=True, timeout=60)
    if r2.returncode != 0:
        problems.append(f"jni-manifest.py --check 失败：{(r2.stderr or r2.stdout).strip()}")
    return problems


def check_provenance(prov_path: Path, jni_dir: Path, fp_file: Path = None) -> list:
    """仓库 prebuilt 来源记录 fail-closed 核对：缺文件、缺任一 ELF/wrapper 记录、缺 ELF 文件、哈希/大小/指纹不一致一律失败。"""
    import hashlib
    problems = []
    prov_path = Path(prov_path)
    jni_dir = Path(jni_dir)
    if prov_path.is_symlink() or not prov_path.is_file():
        return [f"缺少 Provenance 来源记录文件（fail closed）：{prov_path}"]
    prov_text = prov_path.read_text(encoding="utf-8", errors="replace")
    expected_elfs = ("libpoppler.so", "libzcpdftotext.so", "libzcpdftoppm.so", "libzcpdfinfo.so")
    recorded_elfs = {}
    for line in prov_text.splitlines():
        m = re.match(r"^([0-9a-f]{64})\s+(\d+) bytes\s+(lib(?:poppler|zcpdf\w+)\.so)\s*$", line.strip())
        if m and m.group(3) in expected_elfs:
            if m.group(3) in recorded_elfs:
                problems.append(f"BUILD-VERIFICATION.txt 重复记录 {m.group(3)}")
            recorded_elfs[m.group(3)] = (m.group(1), int(m.group(2)))
    for name in expected_elfs:
        target = jni_dir / name
        if name not in recorded_elfs:
            problems.append(f"BUILD-VERIFICATION.txt 缺少 {name} 的 SHA-256/字节数记录（fail closed）")
        if target.is_symlink() or not target.is_file():
            problems.append(f"缺少待核对的 ELF 文件（provenance fail closed）：{target}")
            continue
        if name in recorded_elfs:
            want_sha, want_size = recorded_elfs[name]
            if target.stat().st_size != want_size or hashlib.sha256(target.read_bytes()).hexdigest() != want_sha:
                problems.append(f"{name} 与 BUILD-VERIFICATION.txt 记录的干净可复现构建不一致（改了源码需重新干净构建两次核对并更新记录）")

    mw_list = re.findall(r"^  libzcpopplerwrap\.so SHA-256: ([0-9a-f]{64}) \((\d+) bytes\)\s*$", prov_text, re.M)
    wfile = jni_dir / "libzcpopplerwrap.so"
    if len(mw_list) != 1:
        problems.append(f"BUILD-VERIFICATION.txt 必须恰好一条 libzcpopplerwrap.so SHA-256 记录（fail closed），实际 {len(mw_list)} 条")
    if wfile.is_symlink() or not wfile.is_file():
        problems.append(f"缺少 libzcpopplerwrap.so（provenance fail closed）：{wfile}")
    elif len(mw_list) == 1:
        want_wsha, want_wsize = mw_list[0][0], int(mw_list[0][1])
        if wfile.stat().st_size != want_wsize or hashlib.sha256(wfile.read_bytes()).hexdigest() != want_wsha:
            problems.append("libzcpopplerwrap.so 与 BUILD-VERIFICATION.txt 记录不一致（wrapper 改动后需重编并同步记录）")

    ms_list = re.findall(r"source fingerprint stamp \(zcpopplerwrap\.fp\):\s*([0-9a-f]{16})", prov_text)
    if ms_list:
        fp_path = Path(fp_file) if fp_file is not None else (ROOT / "tools" / "native" / "zcpopplerwrap.fp")
        fp_text = fp_path.read_text(encoding="utf-8").strip() if (fp_path.is_file() and not fp_path.is_symlink()) else ""
        if len(ms_list) != 1 or not fp_text or fp_text != ms_list[0]:
            problems.append(f"zcpopplerwrap.fp（{fp_text!r}）与 BUILD-VERIFICATION.txt 记录指纹戳（{ms_list}）不一致或缺失")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description="Poppler 出包前 / 独立 stage 离线校验")
    parser.add_argument("--jni-dir", type=Path, default=None, help="含 libpoppler.so 等 ELF 的目录（默认仓库 jniLibs/arm64-v8a；--stage 时自动从 stage 推导）")
    parser.add_argument("--skip-wrapper", action="store_true", help="jni-dir 里尚无 libzcpopplerwrap.so 的纯 Poppler 交叉编译阶段使用")
    parser.add_argument("--ndk", default=None)
    parser.add_argument("--skip-wiring", action="store_true")
    parser.add_argument("--independent", action="store_true", help="独立产物模式：只按给定 source/zip/manifest/jni-dir 校验，不读仓库 prebuilts、engine/out、跟踪清单或许可镜像")
    parser.add_argument("--stage", type=Path, default=None, help="独立构建目录（build-android.py 的 work-dir、out 目录或含 runtime/ 的 stage 目录），自动推导 out/source/jni 路径")
    parser.add_argument("--source-dir", type=Path, default=None, help="Poppler runtime 资产源目录（含 etc/fonts.conf、share/poppler、licenses/）")
    parser.add_argument("--out-dir", type=Path, default=None, help="含 poppler-runtime.zip/.sha256/.manifest.json 的输出目录")
    parser.add_argument("--zip", dest="zip_path", type=Path, default=None, help="独立 poppler-runtime.zip 路径")
    parser.add_argument("--sha256", dest="sha_path", type=Path, default=None, help="独立 poppler-runtime.sha256 路径（默认 zip 同目录 poppler-runtime.sha256）")
    parser.add_argument("--manifest", dest="manifest_path", type=Path, default=None, help="独立 poppler-runtime.manifest.json 路径")
    parser.add_argument("--libcxx", type=Path, default=None, help="用于符号闭包核对的 libc++_shared.so（默认依次找 jni-dir、仓库、NDK sysroot）")
    args = parser.parse_args()

    independent = bool(
        args.independent or args.stage or args.source_dir or args.out_dir
        or args.zip_path or args.sha_path or args.manifest_path
    )
    out_dir = args.out_dir
    if out_dir is None and args.stage:
        out_dir = args.stage / "out" if (args.stage / "out").is_dir() else args.stage
    if out_dir is None and args.zip_path is not None:
        out_dir = args.zip_path.parent

    if args.jni_dir is not None:
        jni_dir = args.jni_dir
    elif args.stage is not None:
        jni_candidates = []
        if out_dir is not None:
            jni_candidates.append(out_dir / "jniLibs" / "arm64-v8a")
        jni_candidates.extend([
            args.stage / "jniLibs" / "arm64-v8a",
            args.stage / "stage" / "jniLibs" / "arm64-v8a",
        ])
        jni_dir = next((c for c in jni_candidates if c.is_dir()), jni_candidates[0])
    else:
        jni_dir = DEFAULT_JNI

    if args.source_dir is not None:
        source_dir = args.source_dir
    elif independent:
        src_candidates = []
        if out_dir is not None:
            src_candidates.append(out_dir / "runtime")
        if args.stage is not None:
            src_candidates.extend([args.stage / "runtime", args.stage / "stage" / "runtime"])
        source_dir = next((c for c in src_candidates if c.is_dir()), src_candidates[0] if src_candidates else None)
    else:
        source_dir = None

    zip_path = args.zip_path if args.zip_path is not None else (out_dir / "poppler-runtime.zip" if out_dir is not None else None)
    sha_path = args.sha_path
    manifest_path = args.manifest_path if args.manifest_path is not None else (out_dir / "poppler-runtime.manifest.json" if out_dir is not None else None)

    problems = []
    problems.extend(check_sources_and_patch())
    problems.extend(check_fonts_dtd_and_licenses(source_dir, zip_path, sha_path, manifest_path, independent))

    sysroot29 = find_sysroot29(args.ndk)
    sysroot_libcxx = sysroot29.parent / "libc++_shared.so"
    libcxx_candidates = []
    if args.libcxx is not None:
        libcxx_candidates = [args.libcxx]
    else:
        libcxx_candidates.extend([jni_dir / "libc++_shared.so", jni_dir.parent / "libc++_shared.so"])
        if not independent:
            libcxx_candidates.append(DEFAULT_JNI / "libc++_shared.so")
        libcxx_candidates.append(sysroot_libcxx)
    libcxx = next((c for c in libcxx_candidates if c.is_file()), libcxx_candidates[0])

    problems.extend(elf_check.check_poppler_elfs(jni_dir, libcxx, sysroot29))
    if not args.skip_wrapper:
        wrapper = jni_dir / "libzcpopplerwrap.so"
        if not wrapper.is_file():
            problems.append(f"缺少受控 wrapper 原生程序：{wrapper}")
    # Clean-build provenance: shipped repo prebuilt ELFs must match BUILD-VERIFICATION.txt, fail closed on any gap.
    if not independent and jni_dir.resolve() == DEFAULT_JNI.resolve():
        problems.extend(check_provenance(HERE / "BUILD-VERIFICATION.txt", jni_dir))
    has_app_repo = (ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/EngineInstaller.kt").is_file()
    if not independent and not args.skip_wiring and not args.skip_wrapper and has_app_repo:
        problems.extend(check_wiring())
    if problems:
        print("Poppler 校验失败：", file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 1
    scope = "独立 stage（zip/.sha256/manifest/source/jni-dir，未读仓库 prebuilts）" if independent else "仓库完整"
    print(f"ok：Poppler {scope} 归档/补丁/许可/fonts.dtd/ELF(API29,16KB,RELRO,SONAME,RUNPATH,符号闭包)检查通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
