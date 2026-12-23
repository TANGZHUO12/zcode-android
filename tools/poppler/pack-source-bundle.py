#!/usr/bin/env python3
"""Build / verify the deterministic GPL corresponding-source bundle (tar.gz only) for Poppler.

    python3 -I tools/poppler/pack-source-bundle.py            # write dist/poppler-<ver>-corresponding-source.tar.gz
    python3 -I tools/poppler/pack-source-bundle.py --check [--require-output] [--ndk PATH]

Sidecar note: the deliverable .sha256 sidecar next to the tar.gz is generated and verified ONLY in one
place, by tools/build-release.sh (poppler_source_bundle_gate). This script deliberately neither writes
nor duplicates sidecar logic, so there is never a second/conflicting writer or hash format.

--check verifies:
  1. pinned upstream archives and signatures, deterministic rebuild of the tar.gz bytes;
  2. embedded MANIFEST.sha256 covering every bundle member, required files present, no links/escapes;
  3. BUILD-INSTRUCTIONS.txt paths all exist inside the bundle and standalone flags are documented;
  4. existing dist tar.gz (when present or with --require-output) matches fresh deterministic bytes;
  5. REAL standalone scenarios executed in a fresh temp dir extracted from the candidate bundle (never touching
     repo prebuilts, dist/, engine/out or source tree):
       - tools/build-native.sh --only=zcpopplerwrap fails closed without --no-jni-manifest, and with
         --no-jni-manifest --out-dir cross-compiles a real Android arm64 wrapper ELF using NDK, leaving zero
         JNI manifests or .fp files in the extracted source tree (--check on it passes too);
       - pack-poppler-runtime.py default write refuses missing/tampered fixed manifest without overwriting
         manifest or zip, while --update-manifest + --check maintainers' path works;
       - verify_poppler.py independently verifies a stage via --stage and via explicit
         --source-dir/--zip/--sha256/--manifest/--jni-dir (without reading repo prebuilts), and rejects
         tampered zip / manifest / runtime .sha256 / ELF.
"""
import argparse
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

import poppler_licenses  # noqa: E402
import safe_extract  # noqa: E402

LOCK_PATH = HERE / "sources.lock.json"
SOURCES_DIR = HERE / "sources"
SOURCE_DATE_EPOCH = 1_767_225_600
BUNDLE_TOP = "poppler-26.12.0-corresponding-source"

# Repository-relative regular files included verbatim in the corresponding-source bundle.
REPO_FILES = (
    "tools/poppler/sources.lock.json",
    "tools/poppler/patches/0001-zcode-poppler-data-env.patch",
    "tools/poppler/config/fonts.conf",
    "tools/poppler/config/poppler-link-hook.cmake",
    "tools/poppler/config/pkg-config",
    "tools/poppler/build-android.py",
    "tools/poppler/safe_extract.py",
    "tools/poppler/poppler_licenses.py",
    "tools/poppler/elf_check.py",
    "tools/poppler/verify_poppler.py",
    "tools/poppler/sync-poppler-assets.py",
    "tools/poppler/BUILD-INSTRUCTIONS.txt",
    "tools/poppler/BUILD-VERIFICATION.txt",
    "tools/pack-poppler-runtime.py",
    "tools/native/zcode-poppler-wrapper.c",
    "tools/build-native.sh",
    "android/app/src/main/python/zcode_runner/__init__.py",
    "LICENSE",
)

POP_ELF_NAMES = ("libpoppler.so", "libzcpdftotext.so", "libzcpdftoppm.so", "libzcpdfinfo.so")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def collect_members() -> list:
    """Return sorted [(arcname, payload_bytes, mode)] including MANIFEST.sha256."""
    lock = poppler_licenses.load_lock(LOCK_PATH)
    raw = {}
    for entry in lock["archives"]:
        archive = SOURCES_DIR / entry["filename"]
        safe_extract.verify_archive(archive, entry["sha256"], entry["bytes"])
        raw[f"tools/poppler/sources/{entry['filename']}"] = archive.read_bytes()
        if "signature" in entry:
            sig = SOURCES_DIR / entry["signature"]
            safe_extract.verify_archive(sig, entry["signatureSha256"], None)
            raw[f"tools/poppler/sources/{entry['signature']}"] = sig.read_bytes()
            key = SOURCES_DIR / entry["releaseKey"]
            if key.is_symlink() or not key.is_file():
                raise SystemExit(f"缺少发布公钥：{key}")
            raw[f"tools/poppler/sources/{entry['releaseKey']}"] = key.read_bytes()
    for rel in REPO_FILES:
        path = ROOT / rel
        if path.is_symlink() or not path.is_file():
            raise SystemExit(f"对应源码包缺少仓库文件：{rel}")
        raw[rel] = path.read_bytes()

    manifest_lines = []
    for rel in sorted(raw):
        manifest_lines.append(f"{sha256_bytes(raw[rel])}  {rel}\n")
    raw["MANIFEST.sha256"] = "".join(manifest_lines).encode("utf-8")

    members = []
    for rel in sorted(raw):
        mode = 0o755 if rel in ("tools/poppler/build-android.py", "tools/poppler/config/pkg-config", "tools/build-native.sh") else 0o644
        members.append((f"{BUNDLE_TOP}/{rel}", raw[rel], mode))
    return members


def build_bundle_bytes(members: list) -> bytes:
    tar_buffer = io.BytesIO()
    with tarfile.open(fileobj=tar_buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        dirs = sorted({str(Path(name).parent.as_posix()) for name, _, _ in members})
        all_dirs = set()
        for d in dirs:
            parts = Path(d).parts
            for i in range(1, len(parts) + 1):
                all_dirs.add(Path(*parts[:i]).as_posix())
        for directory in sorted(all_dirs):
            info = tarfile.TarInfo(directory)
            info.type = tarfile.DIRTYPE
            info.mode = 0o755
            info.mtime = SOURCE_DATE_EPOCH
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            archive.addfile(info)
        for name, payload, mode in members:
            info = tarfile.TarInfo(name)
            info.type = tarfile.REGTYPE
            info.size = len(payload)
            info.mode = mode
            info.mtime = SOURCE_DATE_EPOCH
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            archive.addfile(info, io.BytesIO(payload))
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=SOURCE_DATE_EPOCH, compresslevel=9) as gz:
        gz.write(tar_buffer.getvalue())
    return out.getvalue()


def manifest_lines_parse(text: str) -> list:
    out = []
    for line in text.splitlines():
        parts = line.split("  ", 1)
        if len(parts) != 2 or len(parts[0]) != 64:
            raise ValueError(f"bad manifest line: {line!r}")
        out.append((parts[0], parts[1]))
    return out


def check_bundle_layout_and_instructions(rel_files: dict) -> list:
    """核对源码包内自带路径齐全，且 BUILD-INSTRUCTIONS.txt 引用的 tools/... 路径在包内真实存在、独立用法已写明。"""
    problems = []
    for rel in REPO_FILES:
        if rel not in rel_files:
            problems.append(f"对应源码包缺少必需文件：{rel}")
    lock = poppler_licenses.load_lock(LOCK_PATH)
    if len(lock["archives"]) != 9:
        problems.append(f"sources.lock.json 应当恰好 9 个固定归档，实际 {len(lock['archives'])}")
    for entry in lock["archives"]:
        rel = f"tools/poppler/sources/{entry['filename']}"
        payload = rel_files.get(rel)
        if payload is None:
            problems.append(f"对应源码包缺少固定归档 {rel}")
            continue
        if sha256_bytes(payload) != entry["sha256"] or len(payload) != entry["bytes"]:
            problems.append(f"对应源码包内 {rel} 与 sources.lock.json 的 SHA-256/字节数不一致")

    doc_raw = rel_files.get("tools/poppler/BUILD-INSTRUCTIONS.txt")
    if doc_raw is None:
        return problems
    doc = doc_raw.decode("utf-8")
    if "scripts/build-android.py" in doc:
        problems.append("BUILD-INSTRUCTIONS.txt 仍写旧 scripts/build-android.py 路径（包内真实路径是 tools/poppler/build-android.py）")
    for token in re.findall(r"(?<![A-Za-z0-9_./-])tools/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*", doc):
        cleaned = token.rstrip(".:,;")
        if not cleaned:
            continue
        exists = cleaned in rel_files or any(name.startswith(cleaned + "/") for name in rel_files)
        if not exists:
            problems.append(f"BUILD-INSTRUCTIONS.txt 引用了对应源码包内不存在的路径：{token}")
    for needle in (
        "--no-jni-manifest", "--only=zcpopplerwrap", "--update-manifest", "verify_poppler.py",
        "--stage", "--jni-dir", "--manifest", "--source-dir", "--zip",
        "tools/poppler/build-android.py", "tools/build-native.sh", "tools/pack-poppler-runtime.py",
        "tools/poppler/verify_poppler.py", "tools/poppler/sync-poppler-assets.py",
    ):
        if needle not in doc:
            problems.append(f"BUILD-INSTRUCTIONS.txt 缺少独立使用必需说明/参数：{needle}")
    return problems


def verify_bundle_bytes(payload: bytes) -> list:
    problems = []
    try:
        with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as archive:
            infos = archive.getmembers()
            files = [i for i in infos if i.isfile()]
            names = [i.name for i in files]
            if len(names) != len(set(names)):
                problems.append("源码包有重复文件条目")
            if any(i.issym() or i.islnk() or not (i.isfile() or i.isdir()) for i in infos):
                problems.append("源码包含符号链接、硬链接或特殊条目")
            by_name = {}
            for i in files:
                pure_parts = Path(i.name).parts
                if i.name.startswith("/") or ".." in pure_parts or not i.name.startswith(BUNDLE_TOP + "/"):
                    problems.append(f"源码包含非法/越界条目路径：{i.name}")
                    continue
                by_name[i.name] = archive.extractfile(i).read()
            manifest_name = f"{BUNDLE_TOP}/MANIFEST.sha256"
            manifest_raw = by_name.get(manifest_name, b"").decode("utf-8")
            expected = {}
            for digest, rel in manifest_lines_parse(manifest_raw):
                expected[f"{BUNDLE_TOP}/{rel}"] = digest
            actual_files = {k: v for k, v in by_name.items() if k != manifest_name}
            if set(actual_files) != set(expected):
                problems.append("MANIFEST.sha256 文件列表与实际内容不一致")
            for name, content in actual_files.items():
                if sha256_bytes(content) != expected.get(name):
                    problems.append(f"MANIFEST.sha256 哈希不匹配：{name}")
            rel_files = {k[len(BUNDLE_TOP) + 1:]: v for k, v in actual_files.items()}
            problems.extend(check_bundle_layout_and_instructions(rel_files))
    except Exception as error:  # noqa: BLE001
        problems.append(f"源码 tar.gz 无法读取：{error}")
    return problems


def verify_existing_output(out_path: Path, payload: bytes, require_output: bool) -> list:
    problems = []
    if not out_path.is_file():
        if out_path.is_symlink():
            problems.append(f"对应源码包 tar.gz 是符号链接（不允许）：{out_path}")
        if require_output:
            problems.append(f"缺少对应源码交付包：{out_path}")
        return problems
    if out_path.is_symlink():
        problems.append(f"对应源码包 tar.gz 是符号链接（不允许）：{out_path}")
        return problems
    if out_path.read_bytes() != payload:
        problems.append(f"现有 {out_path} 与固定源码/脚本重新打包结果不一致（需重新生成或检查是否有改动）")
    return problems


def resolve_ndk(ndk_arg: str = None) -> Path:
    candidates = []
    for val in (ndk_arg, os.environ.get("ZCODE_NDK"), os.environ.get("ANDROID_NDK_HOME"), os.environ.get("ANDROID_NDK_ROOT")):
        if val:
            candidates.append(Path(val))
    for sdk in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT")):
        if sdk:
            candidates.append(Path(sdk) / "ndk" / "27.2.12479018")
    props = ROOT / "android" / "local.properties"
    if props.is_file():
        for line in props.read_text(encoding="utf-8").splitlines():
            if line.startswith("sdk.dir="):
                candidates.append(Path(line.split("=", 1)[1].strip()) / "ndk" / "27.2.12479018")
    candidates.append(Path.home() / "Library" / "Android" / "sdk" / "ndk" / "27.2.12479018")
    pre = "darwin-x86_64" if sys.platform == "darwin" else "linux-x86_64"
    for c in candidates:
        clang = c / "toolchains" / "llvm" / "prebuilt" / pre / "bin" / "aarch64-linux-android29-clang"
        if c.is_dir() and clang.is_file():
            return c.resolve()
    raise SystemExit("找不到 NDK 27.2.12479018（含 aarch64-linux-android29-clang），无法执行对应源码包独立构建实测；请用 --ndk 指定")


MATERIALIZE_RUNTIME_SNIPPET = r"""
import shutil, sys, tarfile
from pathlib import Path
bundle_root = Path(sys.argv[1])
dest = Path(sys.argv[2])
pop_dir = bundle_root / "tools" / "poppler"
sys.path.insert(0, str(pop_dir))
import poppler_licenses, safe_extract  # noqa: E402

lock = poppler_licenses.load_lock(pop_dir / "sources.lock.json")
for entry in lock["archives"]:
    safe_extract.verify_archive(pop_dir / "sources" / entry["filename"], entry["sha256"], entry["bytes"])
if dest.exists():
    shutil.rmtree(dest)
dest.mkdir(parents=True)
data_entry = next(e for e in lock["archives"] if e["id"] == "poppler-data")
archive = pop_dir / "sources" / data_entry["filename"]
top = data_entry["topDir"]
want = {"cMap", "cidToUnicode", "nameToUnicode", "unicodeMap"}
found = set()
with tarfile.open(str(archive), "r:gz") as tf:
    for m in tf.getmembers():
        if not m.isfile():
            continue
        parts = m.name.split("/")
        if len(parts) >= 3 and parts[0] == top and parts[1] in want:
            rel = "/".join(parts[1:])
            payload = tf.extractfile(m).read()
            out = dest / "share" / "poppler" / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(payload)
            found.add(parts[1])
if found != want:
    raise SystemExit("poppler-data 四个数据目录提取不全：" + str(found))
licenses = poppler_licenses.collect_license_files(lock, pop_dir / "sources", safe_extract.read_verified_member)
for rel, payload in licenses.items():
    out = dest / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(payload)
(dest / "etc").mkdir(parents=True, exist_ok=True)
shutil.copyfile(str(pop_dir / "config" / "fonts.conf"), str(dest / "etc" / "fonts.conf"))
"""


def run_standalone_scenarios(payload: bytes, ndk: Path) -> list:
    """在全新临时目录解包候选源码包并真实执行独立 wrapper 编译、固定清单保护、独立 stage/zip/manifest/jni-dir 验证。

    返回 problems 列表（空为通过）。所有写入都限制在系统临时目录，绝不写仓库或 dist/。
    """
    problems = []

    def run_cmd(label, args, cwd, env, timeout=240, expect_rc=0):
        try:
            r = subprocess.run([str(a) for a in args], cwd=str(cwd), env=env, capture_output=True, text=True, timeout=timeout)
        except Exception as error:  # noqa: BLE001
            problems.append(f"{label} 执行异常：{error}")
            return None
        if expect_rc is not None and r.returncode != expect_rc:
            detail = (r.stderr or r.stdout or "").strip()[-1500:]
            if expect_rc == 0:
                problems.append(f"{label} 失败（rc={r.returncode}）：{detail}")
            else:
                problems.append(f"{label} 应当失败（rc!=0）却通过（rc={r.returncode}）：{detail[:300]}")
        return r

    def run_expect_fail(label, args, cwd, env, timeout=180):
        try:
            r = subprocess.run([str(a) for a in args], cwd=str(cwd), env=env, capture_output=True, text=True, timeout=timeout)
        except Exception as error:  # noqa: BLE001
            problems.append(f"{label} 执行异常：{error}")
            return None
        if r.returncode == 0:
            problems.append(f"{label} 应当失败（rc!=0）却通过（rc=0）：{(r.stdout or '')[-200:]}")
        return r

    tmp = Path(tempfile.mkdtemp(prefix="poppler-gpl-standalone-")).resolve()
    try:
        home = tmp / "home"
        tmpdir_in = tmp / "tmp"
        home.mkdir()
        tmpdir_in.mkdir()
        extract_root = tmp / "extract"
        extract_root.mkdir()
        tar_file = tmp / "bundle.tar.gz"
        tar_file.write_bytes(payload)
        with tarfile.open(str(tar_file), "r:gz") as bundle:
            safe_extract.inspect_members(bundle, BUNDLE_TOP)
            bundle.extractall(str(extract_root))
        B = (extract_root / BUNDLE_TOP).resolve()
        env = {
            "PATH": "/usr/bin:/bin", "HOME": str(home), "TMPDIR": str(tmpdir_in),
            "LC_ALL": "C", "LANG": "C", "ZCODE_NDK": str(ndk),
        }
        py = sys.executable

        # --- Scenario 1: tools/build-native.sh 在独立源码包内的 --no-jni-manifest 行为 ---
        neg_jni = tmp / "neg-jni"
        r_neg = run_expect_fail(
            "源码包内不带 --no-jni-manifest 单独编 wrapper 应当编译前快速失败",
            ["bash", "tools/build-native.sh", "--only=zcpopplerwrap", "--out-dir", neg_jni],
            B, env, timeout=60,
        )
        if r_neg is not None and "--no-jni-manifest" not in (r_neg.stderr + r_neg.stdout):
            problems.append(f"不带 --no-jni-manifest 的失败提示未指明 --no-jni-manifest：{(r_neg.stderr or r_neg.stdout)[-400:]}")
        if (B / "android" / "prebuilts").exists() or (neg_jni / "libzcpopplerwrap.so").exists():
            problems.append("不带 --no-jni-manifest 的失败构建仍创建了 android/prebuilts 或产出了 wrapper")

        indep_jni = tmp / "standalone-jni" / "arm64-v8a"
        run_cmd(
            "源码包内 --only zcpopplerwrap --no-jni-manifest --out-dir 交叉编译 wrapper",
            ["bash", "tools/build-native.sh", "--only", "zcpopplerwrap", "--no-jni-manifest", "--out-dir", indep_jni],
            B, env, timeout=120,
        )
        wrapper_so = indep_jni / "libzcpopplerwrap.so"
        if not wrapper_so.is_file() or wrapper_so.read_bytes()[:4] != b"\x7fELF":
            problems.append("独立编译未产出有效 ELF libzcpopplerwrap.so")
        run_cmd(
            "源码包内独立 wrapper --check（--no-jni-manifest）",
            ["bash", "tools/build-native.sh", "--check", "--only=zcpopplerwrap", "--no-jni-manifest", "--out-dir", indep_jni],
            B, env, timeout=60,
        )
        if (B / "tools" / "native" / "zcpopplerwrap.fp").exists():
            problems.append("--no-jni-manifest 独立构建向源码目录写了 .fp 文件")
        if (B / "android" / "prebuilts").exists() or list(B.rglob("SHA256SUMS.txt")):
            problems.append("独立 wrapper 构建生成了 android/prebuilts 目录或 JNI 清单文件")

        # --- Scenario 2: pack-poppler-runtime.py 默认写模式先核固定清单、--update-manifest 维护者路径 ---
        indep_runtime = tmp / "indep-runtime"
        run_cmd(
            "从源码包自带固定归档独立生成 runtime 源目录",
            [py, "-I", "-B", "-c", MATERIALIZE_RUNTIME_SNIPPET, B, indep_runtime],
            B, env, timeout=120,
        )
        indep_out = tmp / "indep-out"
        pack_cmd = [py, "-I", "-B", "tools/pack-poppler-runtime.py", "--source", indep_runtime, "--out-dir", indep_out]
        run_expect_fail("无固定清单时默认写模式必须拒绝", pack_cmd, B, env, timeout=120)
        if (indep_out / "poppler-runtime.zip").exists() or (indep_out / "poppler-runtime-fixed-manifest.json").exists():
            problems.append("无固定清单时默认写模式仍创建了 zip 或固定清单（自我认证未堵住）")

        fixed_manifest = indep_out / "poppler-runtime-fixed-manifest.json"
        run_cmd("维护者 --update-manifest 显式建立固定清单并打包", pack_cmd + ["--update-manifest"], B, env, timeout=120)
        run_cmd("建立清单后只读 --check", pack_cmd + ["--check"], B, env, timeout=120)
        run_cmd("清单匹配时默认写包", pack_cmd, B, env, timeout=120)

        if fixed_manifest.is_file():
            saved_manifest = fixed_manifest.read_bytes()
            # 篡改固定清单里的一个十六进制字符（保持合法 JSON 结构）。
            text = saved_manifest.decode("utf-8")
            m = re.search(r'"sha256": "([0-9a-f]{64})"', text)
            if m:
                ch = "0" if m.group(1)[0] != "0" else "1"
                pos = m.start(1)
                tampered = (text[:pos] + ch + text[pos + 1:]).encode("utf-8")
            else:
                tampered = saved_manifest + b"\n"
            fixed_manifest.write_bytes(tampered)
            sentinel_zip = b"SENTINEL-OLD-ZIP-MUST-NOT-BE-TOUCHED"
            (indep_out / "poppler-runtime.zip").write_bytes(sentinel_zip)
            r_def_tamper = subprocess.run(pack_cmd, cwd=str(B), env=env, capture_output=True, text=True, timeout=120)
            if r_def_tamper.returncode == 0:
                problems.append("固定清单被篡改后默认写模式竟然成功（自我认证回归）")
            if fixed_manifest.read_bytes() != tampered:
                problems.append("失败的默认写模式覆写了被篡改的固定清单")
            if (indep_out / "poppler-runtime.zip").read_bytes() != sentinel_zip:
                problems.append("固定清单不一致时默认写模式在校验前就改写了 zip 文件")
            run_expect_fail("固定清单篡改后 --check 必须失败", pack_cmd + ["--check"], B, env, timeout=120)
            # 用 --update-manifest 恢复正确清单和 zip 供后续使用
            run_cmd("维护者 --update-manifest 恢复被篡改的固定清单", pack_cmd + ["--update-manifest"], B, env, timeout=120)
        else:
            problems.append("维护者 --update-manifest 后未生成固定参考清单")

        # --- Scenario 3: verify_poppler.py 对独立 stage / zip / manifest / jni-dir 验证 ---
        # 构造与 build-android.py 完全一致的 <work>/out 布局（4 个 Poppler ELF 取自仓库预置作为测试输入，
        # wrapper 用上面刚从源码包源码编出的真 bionic ELF，runtime/zip/manifest 全部来自源码包独立重打）。
        work_a = tmp / "independent-workdir"
        out_a = work_a / "out"
        out_a.mkdir(parents=True)
        shutil.copytree(str(indep_runtime), str(out_a / "runtime"))
        for name in ("poppler-runtime.zip", "poppler-runtime.sha256", "poppler-runtime.manifest.json"):
            shutil.copyfile(str(indep_out / name), str(out_a / name))
        jni_a = out_a / "jniLibs" / "arm64-v8a"
        jni_a.mkdir(parents=True)
        repo_jni = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
        for name in POP_ELF_NAMES:
            src_elf = repo_jni / name
            if not src_elf.is_file():
                problems.append(f"本机测试缺少 Poppler ELF 输入 {src_elf}，无法跑独立 verify_poppler ELF 场景")
            else:
                shutil.copyfile(str(src_elf), str(jni_a / name))
        if wrapper_so.is_file():
            shutil.copyfile(str(wrapper_so), str(jni_a / "libzcpopplerwrap.so"))

        verify_script = B / "tools" / "poppler" / "verify_poppler.py"
        # 环境不携带 ZCODE_NDK，仅传 --ndk，且 cwd 是解包后的源码包根：任何偷偷读仓库 prebuilts 的行为都会被下面的篡改用例抓出。
        env_no_ndk = {k: v for k, v in env.items() if k != "ZCODE_NDK"}
        run_cmd(
            "独立 verify_poppler --stage 正例（不读仓库 prebuilts）",
            [py, "-I", "-B", verify_script, "--stage", work_a, "--ndk", ndk],
            B, env_no_ndk, timeout=180,
        )
        run_cmd(
            "独立 verify_poppler 显式 --source-dir/--zip/--sha256/--manifest/--jni-dir 正例",
            [
                py, "-I", verify_script,
                "--source-dir", out_a / "runtime",
                "--out-dir", out_a,
                "--zip", out_a / "poppler-runtime.zip",
                "--sha256", out_a / "poppler-runtime.sha256",
                "--manifest", out_a / "poppler-runtime.manifest.json",
                "--jni-dir", jni_a,
                "--ndk", ndk,
            ],
            B, env_no_ndk, timeout=180,
        )

        # 反例：篡改独立 stage 的 zip / manifest / sha256 / ELF（仓库 engine/out 完全不动且是好的）。
        zip_a = out_a / "poppler-runtime.zip"
        man_a = out_a / "poppler-runtime.manifest.json"
        sha_a = out_a / "poppler-runtime.sha256"
        good_zip, good_man, good_sha = zip_a.read_bytes(), man_a.read_bytes(), sha_a.read_bytes()

        def expect_indep_verify_fail(label):
            run_expect_fail(
                f"独立 verify_poppler 篡改用例 {label}（读的不是独立文件？）",
                [py, "-I", "-B", verify_script, "--stage", work_a, "--ndk", ndk],
                B, env_no_ndk, timeout=180,
            )

        zb = bytearray(good_zip)
        zb[len(zb) // 2] ^= 0x10
        zip_a.write_bytes(bytes(zb))
        expect_indep_verify_fail("独立 zip 被翻转字节")
        zip_a.write_bytes(good_zip)

        try:
            mobj = json.loads(good_man.decode("utf-8"))
            k0 = sorted(mobj["files"].keys())[0]
            mobj["files"][k0]["sha256"] = "0" * 64
            man_a.write_text(json.dumps(mobj, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
        except Exception:
            man_a.write_bytes(good_man + b"tamper")
        expect_indep_verify_fail("独立 manifest 内文件 sha256 被改")
        man_a.write_bytes(good_man)

        sha_a.write_text("0" * 64 + "\n", encoding="ascii")
        expect_indep_verify_fail("独立 poppler-runtime.sha256 被改")
        sha_a.write_bytes(good_sha)

        pdfinfo = jni_a / "libzcpdfinfo.so"
        good_pdfinfo = pdfinfo.read_bytes() if pdfinfo.is_file() else b""
        pdfinfo.write_bytes(b"NOT-AN-ELF-TAMPERED")
        expect_indep_verify_fail("独立 jni-dir 的 libzcpdfinfo.so 被替换为非 ELF")
        if good_pdfinfo:
            pdfinfo.write_bytes(good_pdfinfo)

        # 同时验证 --stage 自动推导下 wrapper 缺失（未传 --skip-wrapper）会失败，传 --skip-wrapper 则对 4 ELF 放行。
        wrapper_in_a = jni_a / "libzcpopplerwrap.so"
        saved_wrapper = wrapper_in_a.read_bytes() if wrapper_in_a.is_file() else None
        if saved_wrapper is not None:
            wrapper_in_a.unlink()
            r_now = subprocess.run([str(py), "-I", "-B", str(verify_script), "--stage", str(work_a), "--ndk", str(ndk)], cwd=str(B), env=env_no_ndk, capture_output=True, text=True, timeout=180)
            if r_now.returncode == 0:
                problems.append("独立 stage 缺 wrapper 且未加 --skip-wrapper 竟然通过")
            run_cmd(
                "独立 stage --skip-wrapper 只核 4 个 Poppler ELF 正例",
                [py, "-I", "-B", verify_script, "--stage", work_a, "--skip-wrapper", "--ndk", ndk],
                B, env_no_ndk, timeout=180,
            )
            wrapper_in_a.write_bytes(saved_wrapper)
    except Exception as error:  # noqa: BLE001
        import traceback
        problems.append("独立场景检查内部异常：" + "".join(traceback.format_exception_only(type(error), error)).strip())
    finally:
        shutil.rmtree(str(tmp), ignore_errors=True)
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description="Poppler GPL 对应源码确定性打包")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--require-output", action="store_true", help="--check 时若 dist/--out 中不存在 tar.gz 也失败")
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--ndk", default=None, help="独立交叉编译实测用的 NDK 27.2.12479018 路径")
    args = parser.parse_args()
    lock = poppler_licenses.load_lock(LOCK_PATH)
    version = next(e["version"] for e in lock["archives"] if e["id"] == "poppler")
    out_path = args.out or (ROOT / "dist" / f"poppler-{version}-corresponding-source.tar.gz")
    members = collect_members()
    payload = build_bundle_bytes(members)
    if args.check:
        problems = verify_bundle_bytes(payload)
        problems.extend(verify_existing_output(out_path, payload, args.require_output))
        if not problems:
            # 静态与产物一致后才跑真独立场景（编译 + 独立 verify_poppler），场景全在系统临时目录进行。
            try:
                ndk = resolve_ndk(args.ndk)
            except SystemExit as error:
                problems.append(str(error))
                ndk = None
            if ndk is not None:
                problems.extend(run_standalone_scenarios(payload, ndk))
        if problems:
            print("对应源码包检查不通过：", file=sys.stderr)
            for p in problems:
                print(f"  - {p}", file=sys.stderr)
            return 1
        print(f"ok：Poppler 对应源码 tar.gz 与当前源码/脚本/固定归档一致（{len(members)} 个文件，{len(payload)} 字节；"
              f"独立 wrapper 交叉编译、固定清单防自我认证、独立 stage/zip/manifest/jni-dir 验证正反例全部实测通过）")
        return 0

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(payload)
    problems = verify_bundle_bytes(out_path.read_bytes()) + verify_existing_output(out_path, payload, True)
    if problems:
        raise SystemExit("写出的源码包自检失败：" + "; ".join(problems))
    print(f"已写出对应源码包：{out_path} ({out_path.stat().st_size} bytes, sha256 {sha256_bytes(payload)})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
