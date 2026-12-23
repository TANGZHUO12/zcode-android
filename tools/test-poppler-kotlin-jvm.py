#!/usr/bin/env python3
"""Compile and run PopplerRuntime + ToolchainLinks pure-JVM JUnit tests without touching ~/.gradle.

Uses JDK 21 and Kotlin compiler/stdlib/JUnit/coroutines jars already present in the local
Gradle modules-2 cache (read-only). All compiler HOME, TMPDIR and class output stay inside
<repo>/.build/kotlin-jvm-tests/. Also feeds the REAL engine/out/poppler-runtime.zip, .sha256,
manifest and real prebuilt jniLibs into one JUnit test (every production file SHA-checked).

    python3 -I tools/test-poppler-kotlin-jvm.py
"""
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent


def cache_root() -> Path:
    env_home = os.environ.get("GRADLE_USER_HOME")
    return Path(env_home) if env_home else Path.home() / ".gradle"


def find_jar(modules: Path, group: str, artifact: str, version: str) -> Path:
    base = modules / group / artifact / version
    matches = sorted(base.glob(f"*/{artifact}-{version}.jar")) if base.is_dir() else []
    matches = [m for m in matches if m.is_file()]
    if not matches:
        raise SystemExit(f"Gradle 缓存缺少只读 jar：{group}:{artifact}:{version}（先用正常 Gradle 构建一次拉依赖）")
    return matches[0]


def main() -> int:
    modules = cache_root() / "caches" / "modules-2" / "files-2.1"
    toml = (ROOT / "android" / "gradle" / "libs.versions.toml").read_text(encoding="utf-8")
    m = re.search(r'kotlin-compose\s*=\s*\{\s*id\s*=\s*"org\.jetbrains\.kotlin\.plugin\.compose",\s*version\s*=\s*"([^"]+)"', toml)
    if not m:
        raise SystemExit("无法从 android/gradle/libs.versions.toml 解析 Kotlin 版本")
    kotlin_ver = m.group(1)
    junit_ver = (re.search(r'^junit\s*=\s*"([^"]+)"', toml, re.M) or [None, "4.13.2"])[1]

    jdk_home = os.environ.get("JAVA_HOME")
    if not jdk_home or not (Path(jdk_home) / "bin" / "java").is_file():
        candidate = Path.home() / ".dshlauncher" / "tools" / "jdk-21.0.13.1+2" / "Contents" / "Home"
        if candidate.is_dir():
            jdk_home = str(candidate)
    if not jdk_home:
        raise SystemExit("找不到 JDK 21（请设置 JAVA_HOME）")
    java = str(Path(jdk_home) / "bin" / "java")

    compiler_jar = find_jar(modules, "org.jetbrains.kotlin", "kotlin-compiler-embeddable", kotlin_ver)
    stdlib_jar = find_jar(modules, "org.jetbrains.kotlin", "kotlin-stdlib", kotlin_ver)
    script_jar = find_jar(modules, "org.jetbrains.kotlin", "kotlin-script-runtime", kotlin_ver)
    ann_jar = find_jar(modules, "org.jetbrains", "annotations", "13.0")
    junit_jar = find_jar(modules, "junit", "junit", junit_ver)
    hamcrest_jar = find_jar(modules, "org.hamcrest", "hamcrest-core", "1.3")

    cor_base = modules / "org.jetbrains.kotlinx" / "kotlinx-coroutines-core-jvm"
    cor_jars = sorted(
        p for p in cor_base.glob("*/*/kotlinx-coroutines-core-jvm-*.jar")
        if "-sources" not in p.name and "-javadoc" not in p.name
    ) if cor_base.is_dir() else []
    if not cor_jars:
        raise SystemExit("Gradle 缓存缺少 kotlinx-coroutines-core-jvm（Kotlin 编译器运行需要）")
    cor_jar = cor_jars[-1]

    work = ROOT / ".build" / "kotlin-jvm-tests"
    classes = work / "classes"
    tmp = work / "tmp"
    if classes.exists():
        shutil.rmtree(classes)
    classes.mkdir(parents=True)
    tmp.mkdir(parents=True, exist_ok=True)

    env = {"PATH": "/usr/bin:/bin", "HOME": str(work), "TMPDIR": str(tmp), "LC_ALL": "C"}
    compiler_cp = os.pathsep.join(str(p) for p in (compiler_jar, stdlib_jar, script_jar, ann_jar, cor_jar))
    compile_cp = os.pathsep.join(str(p) for p in (stdlib_jar, ann_jar, junit_jar, hamcrest_jar))
    sources = [
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/ToolchainLinks.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/PopplerRuntime.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/ZipEntrySafety.kt",
        ROOT / "android/app/src/test/java/com/tangzhuo/zcode/engine/PopplerRuntimeTest.kt",
        ROOT / "android/app/src/test/java/com/tangzhuo/zcode/engine/ZipEntrySafetyTest.kt",
        ROOT / "android/app/src/test/java/com/tangzhuo/zcode/engine/ToolchainLinksTest.kt",
    ]
    cmd = [
        java, "-Xmx2g", "-Djava.io.tmpdir=" + str(tmp), "-cp", compiler_cp,
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-no-stdlib", "-no-reflect", "-jvm-target", "17",
        "-classpath", compile_cp, "-d", str(classes),
    ] + [str(p) for p in sources]
    built = subprocess.run(cmd, cwd=str(work), env=env, capture_output=True, text=True, timeout=180)
    if built.returncode != 0:
        sys.stderr.write(built.stdout + "\n" + built.stderr)
        return built.returncode

    out_dir = ROOT / "engine" / "out"
    run_cp = os.pathsep.join(str(p) for p in (classes, stdlib_jar, ann_jar, junit_jar, hamcrest_jar))
    props = [
        f"-Dpoppler.real.zip={out_dir / 'poppler-runtime.zip'}",
        f"-Dpoppler.real.sha={out_dir / 'poppler-runtime.sha256'}",
        f"-Dpoppler.real.manifest={out_dir / 'poppler-runtime.manifest.json'}",
        f"-Dpoppler.real.jni={ROOT / 'android/prebuilts/jniLibs/arm64-v8a'}",
        f"-Djava.io.tmpdir={tmp}",
    ]
    tests = [
        "com.tangzhuo.zcode.engine.PopplerRuntimeTest",
        "com.tangzhuo.zcode.engine.ZipEntrySafetyTest",
        "com.tangzhuo.zcode.engine.ToolchainLinksTest",
    ]
    run = subprocess.run(
        [java] + props + ["-cp", run_cp, "org.junit.runner.JUnitCore"] + tests,
        cwd=str(work), env=env, capture_output=True, text=True, timeout=180,
    )
    sys.stdout.write(run.stdout)
    sys.stderr.write(run.stderr)
    if run.returncode != 0:
        return run.returncode

    # Also type-check the Android bridge files (PopplerRuntimeInstaller.kt + real EngineInstaller.kt edit)
    # against the real Android SDK android.jar, stubbing only unrelated sibling installers in .build.
    sdk_dir = None
    props_file = ROOT / "android" / "local.properties"
    if props_file.is_file():
        for line in props_file.read_text(encoding="utf-8").splitlines():
            if line.startswith("sdk.dir="):
                sdk_dir = line.split("=", 1)[1].strip()
                break
    sdk_dir = sdk_dir or os.environ.get("ANDROID_HOME") or str(Path.home() / "Library" / "Android" / "sdk")
    import re as _re
    def _platform_key(jar_path):
        m = _re.fullmatch(r"android-(\d+)(?:\.(\d+))?", jar_path.parent.name)
        return (m is not None, int(m.group(1)) if m else -1, int(m.group(2)) if m and m.group(2) else 0)
    stable_platforms = [p for p in (Path(sdk_dir) / "platforms").glob("android-*/android.jar") if p.is_file() and _re.fullmatch(r"android-\d+(?:\.\d+)?", p.parent.name)]
    platforms = sorted(stable_platforms or [p for p in (Path(sdk_dir) / "platforms").glob("android-*/android.jar") if p.is_file()], key=_platform_key)
    if not platforms:
        sys.stderr.write("找不到 Android SDK platforms/android-*/android.jar 做桥接编译检查\n")
        return 1
    android_jar = platforms[-1]
    stubs = work / "bridge-stubs.kt"
    stubs.write_text(
        """package com.tangzhuo.zcode.engine
import android.content.Context
import java.io.File
object EnginePaths {
    fun engineRoot(c: Context) = File(c.filesDir, "engine")
    fun binDir(c: Context) = File(c.filesDir, "bin")
    fun homeDir(c: Context) = File(c.filesDir, "home")
    fun logsDir(c: Context) = File(c.filesDir, "logs")
    fun tmpDir(c: Context) = File(c.cacheDir, "tmp")
}
enum class FileAccessScope { Storage, Downloads }
object EnginePrefs {
    fun nativeGuardEnabled(c: Context) = true
    fun fileAccessScope(c: Context) = FileAccessScope.Downloads
    fun pythonGuardMode(c: Context) = "enforce"
}
object BuildToolsInstaller { fun install(c: Context) {} }
object GoToolchain { fun install(c: Context) {} }
object GccToolchain { fun install(c: Context) {} }
object CmakeToolchain { fun install(c: Context) {} }
object GdbToolchain { fun install(c: Context) {} }
object ProtocInclude { fun install(c: Context) {} }
object GlibcInclude { fun install(c: Context, dir: File) {} }
""",
        encoding="utf-8",
    )
    bridge_classes = work / "bridge-classes"
    if bridge_classes.exists():
        shutil.rmtree(bridge_classes)
    bridge_classes.mkdir()
    bridge_sources = [
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/ToolchainLinks.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/PopplerRuntime.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/ZipEntrySafety.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/PopplerRuntimeInstaller.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/PythonHost.kt",
        ROOT / "android/app/src/main/java/com/tangzhuo/zcode/engine/EngineInstaller.kt",
        stubs,
    ]
    bridge_cp = os.pathsep.join(str(p) for p in (android_jar, stdlib_jar, ann_jar))
    bcmd = [
        java, "-Xmx2g", "-Djava.io.tmpdir=" + str(tmp), "-cp", compiler_cp,
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-no-stdlib", "-no-reflect", "-jvm-target", "17",
        "-classpath", bridge_cp, "-d", str(bridge_classes),
    ] + [str(p) for p in bridge_sources]
    bbuilt = subprocess.run(bcmd, cwd=str(work), env=env, capture_output=True, text=True, timeout=180)
    if bbuilt.returncode != 0:
        sys.stderr.write(bbuilt.stdout + "\n" + bbuilt.stderr)
        return bbuilt.returncode
    print(f"ok：Android 桥接文件（PopplerRuntimeInstaller.kt、真实 EngineInstaller.kt 改动、PopplerRuntime.kt）对 {android_jar.parent.name} android.jar 编译通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
