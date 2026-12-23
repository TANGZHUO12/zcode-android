#!/usr/bin/env python3
"""内置 PDB 调试 worker 的项目级 Python 隔离（不动普通 python_run 的全桶扫描边界）。

    python3 -I tools/test-python-debug-isolation.py

覆盖：
  1. zcode_runner._make_site_scan(bucket_roots=True)：siteRoots 每项即当前项目桶，只扫该桶 deps；
     bucket_roots=False（普通 python_run 默认）仍按原规则扫 projects 下所有桶，wheel Python 标签过滤两边都生效。
  2. 真实 zcode_runner.boot + zcode_runner.run（隔离子进程，真审计钩子）：
     两项目同名包内容不同只导入当前桶；另一项目独有包不可见；nativeLoadRoots 只放行当前桶的 .so；
     run 前新增模块只扫当前桶；native 符号链接指向桶外时不加载。
  3. 共享库预加载与软链目录：调试包装函数只 CDLL/软链当前项目桶并写独立 libs_dir，不碰全局 python-libs、不串同名 libcommon.so；
     普通 worker 默认 preload_project_libs() 保持原全局行为。
"""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig
import tempfile

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
RUNNER_DIR = ROOT / "android" / "app" / "src" / "main" / "python"
EXT_SUFFIX = sysconfig.get_config_var("EXT_SUFFIX") or ".so"

passed = 0


def ok(name):
    global passed
    passed += 1
    print(f"  ok  {name}")


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def child(plan_file):
    real_stdout = sys.stdout
    try:
        plan = json.loads(Path(plan_file).read_text(encoding="utf-8"))
        sys.path.insert(0, str(RUNNER_DIR))
        import ctypes  # noqa: F401  与真机一致：封存前先在内存里备好 ctypes（boot 第 1b 步会用它）
        import zcode_runner

        report = json.loads(zcode_runner.boot(json.dumps(plan["config"])))
        results = []
        for case in plan["cases"]:
            run = json.loads(zcode_runner.run(json.dumps({"code": case["code"], "cwd": plan["cwd"]})))
            results.append({"name": case["name"], "exitCode": run["exitCode"], "stdout": run["stdout"], "stderr": run["stderr"]})
        real_stdout.write(json.dumps({"report": report, "results": results}, ensure_ascii=False) + "\n")
        real_stdout.flush()
    except BaseException:
        import traceback
        os.write(2, traceback.format_exc().encode("utf-8", "replace"))
        os._exit(1)
    os._exit(0)


def run_sealed(plan_root, config, cases, cwd, tmp_dir=None):
    plan_file = Path(plan_root) / "plan.json"
    plan_file.write_text(json.dumps({"config": config, "cases": cases, "cwd": str(cwd)}, ensure_ascii=False), encoding="utf-8")
    env = dict(os.environ)
    if tmp_dir is not None:
        Path(tmp_dir).mkdir(parents=True, exist_ok=True)
        env["TMPDIR"] = str(tmp_dir)
    done = subprocess.run(
        [sys.executable, "-I", "-S", __file__, "--child", str(plan_file)],
        cwd=str(cwd), env=env, capture_output=True, text=True, timeout=120,
    )
    lines = [line for line in done.stdout.splitlines() if line.startswith("{")]
    assert lines, f"封存子进程失败（退出码 {done.returncode}）：\nstdout={done.stdout}\nstderr={done.stderr[-2000:]}"
    return json.loads(lines[-1])


def put_pkg(bucket_dir, group, module_name, value):
    dep = Path(bucket_dir) / "deps" / group
    site = dep / "site-packages"
    pkg = site / module_name
    pkg.mkdir(parents=True, exist_ok=True)
    (pkg / "__init__.py").write_text(f"VALUE = {value!r}\n", encoding="utf-8")
    return site, pkg


def make_base_config(root, native_dirs, home):
    for rel in ("chaquopy", "site", "app/files/engine"):
        (Path(root) / rel).mkdir(parents=True, exist_ok=True)
    return {
        "chaquopyDir": str(Path(root) / "chaquopy"),
        "siteDir": str(Path(root) / "site"),
        "appDir": str(Path(root) / "app"),
        "nativeDirs": native_dirs,
        "rules": [
            {"path": str(Path(root) / "app" / "files" / "engine"), "mode": "ro"},
            {"path": str(home), "mode": "rw"},
        ],
        "nativeGuard": False,
    }


def main():
    sys.path.insert(0, str(RUNNER_DIR))
    import zcode_runner

    stdlib = sysconfig.get_paths()["stdlib"]
    platstdlib = sysconfig.get_paths()["platstdlib"]
    native_dirs = list(dict.fromkeys([stdlib, platstdlib]))
    tmp = Path(tempfile.mkdtemp(prefix="zc-debug-isolation-")).resolve()
    try:
        home = tmp / "home"
        projects = home / ".zcode" / "projects"
        ws_root = home / ".zcode" / "workspace"
        ws_a, ws_b = ws_root / "proj-a", ws_root / "proj-b"
        for ws in (ws_a, ws_b, projects):
            ws.mkdir(parents=True, exist_ok=True)

        bucket_a = projects / "aaaaaaaaaaaaaaaa"
        bucket_b = projects / "bbbbbbbbbbbbbbbb"
        site_a, _ = put_pkg(bucket_a, "py-data", "same_pkg", "pkg-A-v1")
        put_pkg(bucket_a, "py-data", "only_a_pkg", "only-A")
        site_b, _ = put_pkg(bucket_b, "py-data", "same_pkg", "pkg-B")
        put_pkg(bucket_b, "py-data", "only_b_pkg", "only-B")
        put_pkg(bucket_a, "py-pdf", "pdf_group_a", "pdf-A")
        put_pkg(bucket_b, "py-pdf", "pdf_group_b", "pdf-B")

        # 1. 纯 _make_site_scan：bucket_roots=True 不 listdir projects 根、只扫当前桶。
        def forbidden_listdir(_path):
            raise AssertionError("bucket_roots=True 不得 listdir 枚举项目桶")

        scan_a = zcode_runner._make_site_scan(
            forbidden_listdir, os.path.isdir, os.path.join, os.path.realpath,
            [str(bucket_a)], ("py-data", "py-pdf"), bucket_roots=True,
        )()
        assert sorted(scan_a) == sorted([os.path.realpath(str(site_a)), os.path.realpath(str(bucket_a / "deps/py-pdf/site-packages"))]), scan_a

        scan_normal = zcode_runner._make_site_scan(
            os.listdir, os.path.isdir, os.path.join, os.path.realpath,
            [str(projects)], ("py-data",), bucket_roots=False,
        )()
        assert len(scan_normal) == 2 and any("bbbbbbbbbbbbbbbb" in p for p in scan_normal), scan_normal

        # wheel 标签过滤在 bucket_roots=True 下仍生效。
        old_dep = bucket_a / "deps" / "py-db"
        (old_dep / "site-packages").mkdir(parents=True, exist_ok=True)
        (old_dep / ".zcode-dep.json").write_text(json.dumps({"wheels": [{"file": "x-1-0-cp999-cp999-android_24_arm64_v8a.whl"}]}), encoding="utf-8")
        scan_tag = zcode_runner._make_site_scan(
            forbidden_listdir, os.path.isdir, os.path.join, os.path.realpath,
            [str(bucket_a)], ("py-db",), read_text=lambda p: Path(p).read_text(encoding="utf-8"), python_tag="cp313", bucket_roots=True,
        )()
        assert scan_tag == [], scan_tag
        ok("siteRootsAreBuckets 只扫当前桶目录且不枚举父目录；普通模式仍扫全部桶；wheel 标签过滤保留")

        # 2. 真 zcode_runner.boot 封存 + 审计钩子：项目 A 会话。
        dummy_a = Path(site_a) / f"zcmod_a{EXT_SUFFIX}"
        dummy_a.write_bytes(b"not-an-elf-for-audit-gate-test")
        dummy_b = Path(site_b) / f"zcmod_b{EXT_SUFFIX}"
        dummy_b.write_bytes(b"not-an-elf-for-audit-gate-test")

        cases_a = [
            {"name": "same-pkg", "code": "import same_pkg\nprint(same_pkg.VALUE)"},
            {"name": "other-only-pkg", "code": (
                "try:\n    import only_b_pkg\n    print('LEAKED', only_b_pkg.VALUE)\n"
                "except ModuleNotFoundError:\n    print('NOT_VISIBLE')\n"
            )},
            {"name": "own-only-pkg", "code": "import only_a_pkg\nprint(only_a_pkg.VALUE)"},
            {"name": "sys-path-buckets", "code": (
                "import sys\n"
                f"projs = {str(projects)!r} + '/'\n"
                "hits = sorted(p for p in sys.path if p.startswith(projs))\n"
                "print('\\n'.join(hits))\n"
            )},
            {"name": "own-native-audit", "code": (
                "try:\n    import zcmod_a\n    print('UNEXPECTED_OK')\n"
                "except ImportError as e:\n"
                "    print('AUDIT_DENIED' if '不能加载这个原生模块' in str(e) else 'AUDIT_ALLOWED')\n"
            )},
            {"name": "other-native-audit", "code": (
                f"import sys\nsite_b = {str(site_b)!r}\nsys.path.insert(0, site_b)\n"
                "try:\n    import zcmod_b\n    print('UNEXPECTED_OK')\n"
                "except ImportError as e:\n"
                "    print('AUDIT_DENIED' if '不能加载这个原生模块' in str(e) else 'AUDIT_ALLOWED:' + str(e))\n"
                "finally:\n    sys.path.remove(site_b)\n"
            )},
            {"name": "make-late-files", "code": (
                "from pathlib import Path\n"
                f"Path({str(site_a)!r}, 'late_a.py').write_text('V = \"late-A\"\\n', encoding='utf-8')\n"
                f"Path({str(site_b)!r}, 'late_b.py').write_text('V = \"late-B\"\\n', encoding='utf-8')\n"
                "print('written')\n"
            )},
            {"name": "late-import", "code": (
                "import late_a\nprint('LATE_A=' + late_a.V)\n"
                "try:\n    import late_b\n    print('LATE_B_LEAKED')\n"
                "except ModuleNotFoundError:\n    print('LATE_B=NOT_VISIBLE')\n"
            )},
            {"name": "tmp-in-bucket", "code": (
                "import os, tempfile\n"
                "fd, p = tempfile.mkstemp(prefix='zc-dbg-', suffix='.tmp')\n"
                "os.write(fd, b'tmp-A-payload')\n"
                "os.close(fd)\n"
                "print('TMP_ENV=' + os.path.realpath(os.environ['TMPDIR']))\n"
                "print('TMP_DEFAULT=' + os.path.realpath(tempfile.gettempdir()))\n"
                "print('TMP_FILE=' + os.path.realpath(p))\n"
                "print('TMP_READBACK=' + open(p, 'rb').read().decode())\n"
            )},
        ]
        cfg_a = make_base_config(tmp / "run-a", native_dirs, home)
        cfg_a.update({
            "siteRoots": [str(bucket_a)],
            "nativeLoadRoots": [str(bucket_a)],
            "siteRootsAreBuckets": True,
            "projectPackages": ["py-data", "py-pdf", "py-db", "py-office"],
        })
        tmp_a_launch = bucket_a / "python-debug-tmp" / "session-a1"
        out_a = run_sealed(tmp / "run-a", cfg_a, cases_a, ws_a, tmp_dir=tmp_a_launch)
        by_name_a = {item["name"]: item for item in out_a["results"]}
        tmp_lines_a = dict(line.split("=", 1) for line in by_name_a["tmp-in-bucket"]["stdout"].splitlines() if "=" in line)
        expected_tmp_a = os.path.realpath(str(tmp_a_launch))
        assert tmp_lines_a.get("TMP_ENV") == expected_tmp_a, tmp_lines_a
        assert tmp_lines_a.get("TMP_DEFAULT") == expected_tmp_a, tmp_lines_a
        assert tmp_lines_a["TMP_FILE"].startswith(expected_tmp_a + os.sep), tmp_lines_a
        assert not tmp_lines_a["TMP_FILE"].startswith(os.path.realpath(str(bucket_b)) + os.sep), "A 临时文件不得落进项目 B 桶"
        assert tmp_lines_a.get("TMP_READBACK") == "tmp-A-payload"
        assert Path(tmp_lines_a["TMP_FILE"]).is_file() and Path(tmp_lines_a["TMP_FILE"]).read_bytes() == b"tmp-A-payload"
        assert by_name_a["same-pkg"]["stdout"].strip() == "pkg-A-v1", by_name_a["same-pkg"]
        assert by_name_a["other-only-pkg"]["stdout"].strip() == "NOT_VISIBLE", by_name_a["other-only-pkg"]
        assert by_name_a["own-only-pkg"]["stdout"].strip() == "only-A", by_name_a["own-only-pkg"]
        path_lines_a = [line for line in by_name_a["sys-path-buckets"]["stdout"].splitlines() if line.strip()]
        assert path_lines_a and all(os.path.realpath(line).startswith(os.path.realpath(str(bucket_a)) + os.sep) for line in path_lines_a), path_lines_a
        assert by_name_a["own-native-audit"]["stdout"].strip() == "AUDIT_ALLOWED", by_name_a["own-native-audit"]
        assert by_name_a["other-native-audit"]["stdout"].strip() == "AUDIT_DENIED", by_name_a["other-native-audit"]
        assert by_name_a["late-import"]["stdout"].strip() == "LATE_A=late-A\nLATE_B=NOT_VISIBLE", by_name_a["late-import"]
        assert all(str(bucket_b) not in p for p in out_a["report"]["site_packages"]), out_a["report"]["site_packages"]
        ok("真 boot/审计钩子：A 只导入本桶包、不扫到 B 新增模块，nativeLoadRoots 拒 B 的原生模块，TMPDIR/tempfile 落本桶 launch 目录")

        # 3. 换到项目 B 起独立封存子进程：同名包拿到 B 的值，A 独有包与 A 的 late 模块不可见。
        cases_b = [
            {"name": "same-pkg", "code": "import same_pkg\nprint(same_pkg.VALUE)"},
            {"name": "no-a-pkgs", "code": (
                "missing = []\n"
                "for name in ('only_a_pkg', 'pdf_group_a', 'late_a'):\n"
                "    try:\n        __import__(name)\n"
                "    except ModuleNotFoundError:\n        missing.append(name)\n"
                "print(','.join(missing))\n"
            )},
            {"name": "own-b-pkgs", "code": "import only_b_pkg, pdf_group_b\nprint(only_b_pkg.VALUE, pdf_group_b.VALUE)"},
            {"name": "tmp-in-bucket-b", "code": (
                "import os, tempfile\n"
                "print('B_TMP=' + os.path.realpath(tempfile.gettempdir()))\n"
                "b_files = os.listdir(tempfile.gettempdir())\n"
                "print('B_SEES_A_TMP_FILE=' + str(any(n.startswith('zc-dbg-') for n in b_files)))\n"
            )},
        ]
        cfg_b = make_base_config(tmp / "run-b", native_dirs, home)
        cfg_b.update({
            "siteRoots": [str(bucket_b)],
            "nativeLoadRoots": [str(bucket_b)],
            "siteRootsAreBuckets": True,
            "projectPackages": ["py-data", "py-pdf", "py-db", "py-office"],
        })
        tmp_b_launch = bucket_b / "python-debug-tmp" / "session-b1"
        out_b = run_sealed(tmp / "run-b", cfg_b, cases_b, ws_b, tmp_dir=tmp_b_launch)
        by_name_b = {item["name"]: item for item in out_b["results"]}
        tmp_b_lines = dict(line.split("=", 1) for line in by_name_b["tmp-in-bucket-b"]["stdout"].splitlines() if "=" in line)
        assert tmp_b_lines.get("B_TMP") == os.path.realpath(str(tmp_b_launch)), tmp_b_lines
        assert tmp_b_lines.get("B_SEES_A_TMP_FILE") == "False", "B 默认临时目录不得看到 A 会话留下的临时文件"
        assert by_name_b["same-pkg"]["stdout"].strip() == "pkg-B", by_name_b["same-pkg"]
        assert by_name_b["no-a-pkgs"]["stdout"].strip() == "only_a_pkg,pdf_group_a,late_a", by_name_b["no-a-pkgs"]
        assert by_name_b["own-b-pkgs"]["stdout"].strip() == "only-B pdf-B", by_name_b["own-b-pkgs"]
        ok("切到项目 B：同名包拿到 B 内容，A 的包组、独有包与后加模块都不可见")

        # 4. 共享库预加载与软链隔离（CDLL 用记录桩避免真加载非 ELF 测试文件）。
        lib_a = Path(site_a) / "chaquopy" / "lib"
        lib_b = Path(site_b) / "chaquopy" / "lib"
        lib_a.mkdir(parents=True, exist_ok=True)
        lib_b.mkdir(parents=True, exist_ok=True)
        (lib_a / "libonly_a.so").write_bytes(b"lib-a")
        (lib_a / "libcommon.so").write_bytes(b"common-A")
        (lib_b / "libonly_b.so").write_bytes(b"lib-b")
        (lib_b / "libcommon.so").write_bytes(b"common-B")
        # A 目录里放一个指向 B 的 .so 软链：scoped 预加载也不得借它把 B 的库加载进来。
        try:
            (lib_a / "libleak_to_b.so").symlink_to(lib_b / "libonly_b.so")
        except OSError:
            pass

        normal_worker = load_module("zc_normal_worker_test", ROOT / "engine" / "python-worker.py")
        debug_worker = load_module("zc_debug_worker_test", ROOT / "engine" / "python-debug-worker.py")
        # 注意：ctypes 只在 main() 局部导入，不能放进 __main__ 全局（boot 的 _sweep 会把 ctypes 模块全局换成 _Denied）。
        import ctypes

        calls = []

        class FakeCDLL:
            def __init__(self, path, mode=0):
                calls.append((str(path), mode))

        real_cdll = ctypes.CDLL
        real_home = os.environ.get("HOME")
        libs_a1 = bucket_a / "python-debug-libs" / "worker1"
        libs_a2 = bucket_a / "python-debug-libs" / "worker2"
        libs_b1 = bucket_b / "python-debug-libs" / "worker1"
        global_libs = home / ".zcode" / "python-libs"
        try:
            ctypes.CDLL = FakeCDLL
            os.environ["HOME"] = str(home)

            # 调试 A 会话 1：只加载 A 的库（排除指向 B 的软链），只软链到 libs_a1。
            debug_worker.preload_project_libs([str(bucket_a)], str(libs_a1))
            loaded_a1 = {p for p, _ in calls}
            assert loaded_a1 == {str(lib_a / "libonly_a.so"), str(lib_a / "libcommon.so")}, loaded_a1
            assert not global_libs.exists(), "调试预加载绝不能创建或写入全局 python-libs"
            links_a1 = sorted(p.name for p in libs_a1.iterdir())
            assert links_a1 == ["libcommon.so", "libonly_a.so"], links_a1
            assert Path(os.readlink(libs_a1 / "libcommon.so")).read_bytes() == b"common-A"

            # 换 B 会话：独立 libs 目录，同名 libcommon.so 指向 B，A 的旧软链不被改写；B 库在 A 会话目录里不存在。
            calls.clear()
            debug_worker.preload_project_libs([str(bucket_b)], str(libs_b1))
            loaded_b1 = {p for p, _ in calls}
            assert loaded_b1 == {str(lib_b / "libonly_b.so"), str(lib_b / "libcommon.so")}, loaded_b1
            assert (libs_b1 / "libcommon.so").resolve().read_bytes() == b"common-B"
            assert (libs_a1 / "libcommon.so").resolve().read_bytes() == b"common-A"
            assert not (libs_a1 / "libonly_b.so").exists()
            assert not global_libs.exists()
            assert not (home / ".zcode" / "python-libs-debug").exists(), "公共 ~/.zcode/python-libs-debug 不得再创建"
            assert libs_a1.parent == bucket_a / "python-debug-libs" and libs_b1.parent == bucket_b / "python-debug-libs"
            # 预加载不写临时目录：A 临时目录里仍只有 A 目标自己写的那一份临时文件。
            assert [p.name for p in tmp_a_launch.iterdir()] == [Path(tmp_lines_a["TMP_FILE"]).name]
            ok("调试预加载只 CDLL/软链当前桶（含防软链逃逸）到桶内 python-debug-libs/<launch>，隔离 libcommon.so 且不碰全局/python-libs-debug")

            # 普通 worker 默认调用：保持原有全项目扫描 + 全局 python-libs 行为不变（显式钉住未改的边界）。
            calls.clear()
            ret = normal_worker.preload_project_libs()
            assert ret is None
            loaded_normal = {p for p, _ in calls}
            assert str(lib_a / "libonly_a.so") in loaded_normal and str(lib_b / "libonly_b.so") in loaded_normal, loaded_normal
            assert global_libs.is_dir(), "普通 python_run 仍应使用全局 ~/.zcode/python-libs（现有行为）"
            ok("普通 preload_project_libs() 原全桶扫描 + 全局 python-libs 行为保持不变（边界显式留痕）")
        finally:
            ctypes.CDLL = real_cdll
            if real_home is None:
                os.environ.pop("HOME", None)
            else:
                os.environ["HOME"] = real_home

        print(f"ok：{passed} 组内置 PDB Python 项目级隔离检查全部通过")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--child":
        child(sys.argv[2])
    else:
        main()
