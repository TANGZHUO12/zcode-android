import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createJdbServer } from "../engine/jdb/server.mjs";
import { createPdbServer } from "../engine/pdb/server.mjs";
import {
  externalJdbLaunchSpecs, externalJdkAvailability, jdbAvailability, projectJdbLaunchSpecs,
  resolveProjectGuard, startProjectJdb, createJdbAdapters,
} from "../engine/jdb/runtimes.mjs";
import {
  externalPdbLaunchSpec, externalPythonAvailability, pdbAvailability,
} from "../engine/pdb/runtimes.mjs";
import { MAX_CLASS_FILE_BYTES, readClassHeaderMajor } from "../engine/debug-runtime.mjs";
import { depById, depDir } from "../engine/project-deps.mjs";
import {
  ENGINE_DIR, JDB_JAR, PDB_DRIVER, makeFakeNativeDir, makeTempDir, resolveJdkHome, resolvePython, writeProjectGuardFixture,
} from "./lib/debug-test-env.mjs";

function parseJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function writeGuardRules(appDir, content) {
  const dir = join(appDir, "files", "run");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "guard-rules.json"), typeof content === "string" ? content : JSON.stringify(content));
}

function setup() {
  const base = makeTempDir("zc-jdb-guard-");
  const appDir = join(base, "app");
  const nativeDir = join(base, "native");
  const workspace = join(base, "ws");
  mkdirSync(workspace, { recursive: true });
  const python = resolvePython();
  const java17 = join(resolveJdkHome(17), "bin");
  const java21 = join(resolveJdkHome(21), "bin");
  mkdirSync(join(appDir, "files", "cli", "python", "zcode-debug"), { recursive: true });
  mkdirSync(join(appDir, "files", "cli", "python", "bin"), { recursive: true });
  mkdirSync(join(appDir, "files", "cli", "jdk", "zcode-debug"), { recursive: true });
  mkdirSync(join(appDir, "files", "cli", "jdk", "bin"), { recursive: true });
  writeFileSync(join(appDir, "files", "cli", "python", "zcode-debug", "driver.py"), readFileSync(PDB_DRIVER));
  writeFileSync(join(appDir, "files", "cli", "jdk", "zcode-debug", "jdb.jar"), readFileSync(JDB_JAR));
  writeFileSync(join(appDir, "files", "cli", "python", "bin", "python3.13"), "elf-placeholder");
  writeFileSync(join(appDir, "files", "cli", "jdk", "bin", "java"), "elf-placeholder");
  writeFileSync(join(appDir, "files", "cli", "registry.json"), JSON.stringify({
    python: { executable: "bin/python3.13", version: "3.13.18", enabled: true },
    jdk: { executable: "bin/java", version: "21.0.13.1", enabled: true },
  }));

  const depOpts = { home: join(appDir, "files", "home"), cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } };
  const jdkDep = depById("jdk");
  const projectJdkDir = depDir("jdk", depOpts);
  mkdirSync(join(projectJdkDir, "lib"), { recursive: true });
  writeFileSync(join(projectJdkDir, "lib", "libjdwp.so"), "jdwp-marker");
  const marker = { version: jdkDep.version, sha256: jdkDep.sha256 };
  writeFileSync(join(projectJdkDir, ".zcode-dep.json"), JSON.stringify(marker));

  const { logZctool, logJava } = makeFakeNativeDir({
    nativeDir, appDir, python, java21: join(java21, "java"), java17: join(java17, "java"),
  });
  const guard = writeProjectGuardFixture(nativeDir, appDir);

  const classes = join(workspace, "classes");
  mkdirSync(classes, { recursive: true });
  const src = join(workspace, "GuardDemo.java");
  writeFileSync(src, "public class GuardDemo { public static void main(String[] a) { System.out.println(\"ok\"); } }\n");
  execFileSync(join(java17, "javac"), ["--release", "17", "-g", "-d", classes, src]);

  return {
    base, appDir, nativeDir, workspace, classes, python, java17, java21, projectJdkDir, marker,
    logZctool, logJava, guardLib: guard.guardLib, guardRules: guard.guardRules,
  };
}

function baseSpecArgs(f) {
  return {
    appDir: f.appDir, nativeDir: f.nativeDir, engineDir: ENGINE_DIR,
    workspace: f.workspace, classPath: [f.classes], mainClass: "GuardDemo", args: [],
  };
}

test("P0-1 正常路径：helper 与目标共享可信 LD_PRELOAD/规则/enforce，外部伪造 guard 环境变量无效", () => {
  const f = setup();
  const poisonEnv = {
    ...process.env,
    LD_PRELOAD: "/tmp/evil.so",
    ZCODE_GUARD_RULES: "/tmp/evil-rules.json",
    ZCODE_GUARD_MODE: "observe",
    ZCODE_JAVA_CHECK: "1",
    ZCODE_JAVA_XMX: "4096m",
    LD_LIBRARY_PATH: "/tmp/evil-lib",
  };
  const specs = projectJdbLaunchSpecs({ ...baseSpecArgs(f), env: poisonEnv });
  assert.equal(specs.helper.options.env.LD_PRELOAD, f.guardLib);
  assert.equal(specs.helper.options.env.ZCODE_GUARD_RULES, f.guardRules);
  assert.equal(specs.helper.options.env.ZCODE_GUARD_MODE, "enforce");
  const tEnv = specs.target("127.0.0.1:45678", "0123456789abcdef".repeat(4)).options.env;
  assert.equal(tEnv.LD_PRELOAD, f.guardLib);
  assert.ok(specs.target("127.0.0.1:45678", "0123456789abcdef".repeat(4)).args.includes("-Dzcode.jdb.nonce=" + "0123456789abcdef".repeat(4)));
  assert.throws(() => specs.target("127.0.0.1:45678"), /nonce/);
  assert.equal(tEnv.ZCODE_GUARD_RULES, f.guardRules);
  assert.equal(tEnv.ZCODE_GUARD_MODE, "enforce");
  assert.equal(tEnv.ZCODE_JAVA_CHECK, undefined);
  assert.equal(tEnv.ZCODE_JAVA_XMX, undefined);
  assert.equal(tEnv.LD_LIBRARY_PATH, undefined);
  // ANDROID_ROOT / ANDROID_DATA 非空时可保留（bionic ART/libjdwp 需要）。
  const withAndroid = projectJdbLaunchSpecs({ ...baseSpecArgs(f), env: { ...poisonEnv, ANDROID_ROOT: "/system", ANDROID_DATA: "/data" } });
  assert.equal(withAndroid.helper.options.env.ANDROID_ROOT, "/system");
  assert.equal(withAndroid.helper.options.env.ANDROID_DATA, "/data");
  // guardRulesPath 参数也不能指向预期路径之外的规则文件（见下组反例），默认即精确路径。
  const g = resolveProjectGuard({ appDir: f.appDir, nativeDir: f.nativeDir });
  assert.equal(g.ZCODE_GUARD_RULES, f.guardRules);
  assert.equal(g.LD_PRELOAD, f.guardLib);
});

test("P0-1 fail closed：缺库/软链库/目录库/缺规则/规则软链或异地路径/坏 JSON/空 rw，绝不 spawn 任何 JVM，也绝不回退外置 JDK", async () => {
  const f = setup();
  const outsideDir = join(f.base, "outside");
  mkdirSync(outsideDir, { recursive: true });
  const outsideLib = join(outsideDir, "libzcguard.so");
  writeFileSync(outsideLib, "outside-lib");
  const outsideRules = join(outsideDir, "rules.json");
  writeFileSync(outsideRules, JSON.stringify({ rw: [f.appDir] }));

  const assertNoNewJvm = (beforeJava, beforeZc) => {
    assert.equal(parseJsonl(f.logJava).length, beforeJava, "fail-closed 前绝不允许 spawn 任何项目 JVM");
    assert.equal(parseJsonl(f.logZctool).length, beforeZc, "fail-closed 绝不允许回退启动外置 JDK 进程");
  };

  const cases = [
    {
      name: "缺少 libzcguard.so",
      apply() { rmSync(f.guardLib, { force: true }); },
      match: /原生护栏/,
    },
    {
      name: "libzcguard.so 是指向外部真实库的软链",
      apply() { rmSync(f.guardLib, { force: true }); symlinkSync(outsideLib, f.guardLib); },
      match: /软链/,
    },
    {
      name: "libzcguard.so 即使指向 nativeDir 内其它文件也是软链拒绝",
      apply() {
        rmSync(f.guardLib, { force: true });
        writeFileSync(join(f.nativeDir, "real-copy.so"), "x");
        symlinkSync(join(f.nativeDir, "real-copy.so"), f.guardLib);
      },
      match: /软链/,
    },
    {
      name: "libzcguard.so 是目录",
      apply() { rmSync(f.guardLib, { force: true }); mkdirSync(f.guardLib); },
      match: /普通文件|原生护栏库/,
    },
    {
      name: "缺少 guard-rules.json",
      apply() { rmSync(f.guardRules, { force: true }); },
      match: /规则文件/,
    },
    {
      name: "guard-rules.json 是指向外部合法 JSON 的软链",
      apply() { rmSync(f.guardRules, { force: true }); symlinkSync(outsideRules, f.guardRules); },
      match: /不受信/,
    },
    {
      name: "guard-rules.json 内容不是 JSON",
      apply() { writeGuardRules(f.appDir, "{broken"); },
      match: /内容无效/,
    },
    {
      name: "guard-rules.json 的 rw 为空数组",
      apply() { writeGuardRules(f.appDir, { rw: [] }); },
      match: /内容无效/,
    },
    {
      name: "guard-rules.json 缺少 rw 字段",
      apply() { writeGuardRules(f.appDir, { ro: ["/system"] }); },
      match: /内容无效/,
    },
  ];

  for (const item of cases) {
    // 每个 case 前恢复干净夹具。
    if (existsSync(f.guardLib) || (lstatExistsSync(f.guardLib))) rmSync(f.guardLib, { recursive: true, force: true });
    rmSync(f.guardRules, { force: true });
    writeProjectGuardFixture(f.nativeDir, f.appDir);
    item.apply();

    const beforeJava = parseJsonl(f.logJava).length;
    const beforeZc = parseJsonl(f.logZctool).length;
    assert.throws(() => projectJdbLaunchSpecs(baseSpecArgs(f)), item.match, item.name);
    await assert.rejects(startProjectJdb({ ...baseSpecArgs(f), env: process.env }), item.match, item.name);
    assertNoNewJvm(beforeJava, beforeZc);

    // 完整 server 链路：project 与 external 都标可用，仍 fail closed 且 external 适配器一次都没被调用。
    const realAdapters = createJdbAdapters({ appDir: f.appDir, nativeDir: f.nativeDir, engineDir: ENGINE_DIR });
    let externalCalls = 0;
    const jserver = createJdbServer({
      workspace: f.workspace,
      availability: () => jdbAvailability({ appDir: f.appDir, workspace: f.workspace }),
      adapters: {
        project: realAdapters.project,
        external: (args) => { externalCalls += 1; return realAdapters.external(args); },
      },
    });
    try {
      assert.equal(jdbAvailability({ appDir: f.appDir, workspace: f.workspace }).external.installed, true, "测试前提：外置 JDK 可用，用以验证不回退");
      const outcome = await jserver.callTool("jdb_start", { runtime: "project", mainClass: "GuardDemo", classPath: [f.classes] });
      assert.equal(outcome.isError, true, `${item.name}：server 必须拒绝启动`);
      assert.equal(jserver.hasSession(), false, `${item.name}：失败后不得残留会话`);
      assert.equal(externalCalls, 0, `${item.name}：绝不自动回退外置 JDK`);
    } finally {
      await jserver.close();
    }
    assertNoNewJvm(beforeJava, beforeZc);
  }

  // guardRulesPath 参数指向另一份内容完全合法的规则文件：也必须 fail closed（防止调用方传错路径绕过固定可信位置）。
  rmSync(f.guardRules, { force: true });
  writeProjectGuardFixture(f.nativeDir, f.appDir);
  const altDir = join(f.base, "alt-run");
  mkdirSync(altDir, { recursive: true });
  const altRules = join(altDir, "guard-rules.json");
  writeFileSync(altRules, JSON.stringify({ rw: [f.appDir] }));
  assert.throws(() => resolveProjectGuard({ appDir: f.appDir, nativeDir: f.nativeDir, guardRulesPath: altRules }), /不受信/);
  await assert.rejects(
    startProjectJdb({ ...baseSpecArgs(f), guardRulesPath: altRules }),
    /不受信/,
  );
});

function lstatExistsSync(p) {
  try { return Boolean(lstatSync(p)); } catch { return false; }
}

test("P2 版本与 executable 同源：record.version / marker.version 生效，--program 用注册 executable，不回退默认入口", async () => {
  const f = setup();
  const regFile = join(f.appDir, "files", "cli", "registry.json");
  const reg = JSON.parse(readFileSync(regFile, "utf8"));

  // 1) 外置 JDK：版本取 record.version（非 catalog 21.0.13.1），--program 用 record.executable。
  writeFileSync(join(f.appDir, "files", "cli", "jdk", "bin", "java-custom"), "elf");
  reg.jdk = { executable: "bin/java-custom", version: "21.0.99-real-record", enabled: true };
  writeFileSync(regFile, JSON.stringify(reg));
  const jAvail = externalJdkAvailability(f.appDir);
  assert.equal(jAvail.installed, true);
  assert.equal(jAvail.version, "21.0.99-real-record");
  const jSpec = externalJdbLaunchSpecs({
    appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, classPath: [f.classes], mainClass: "GuardDemo", args: [],
  });
  assert.deepEqual(jSpec.helper.args.slice(0, 4), ["run", "--program", "bin/java-custom", "jdk"]);
  assert.deepEqual(jSpec.target("127.0.0.1:12345", "cd".repeat(32)).args.slice(0, 4), ["run", "--program", "bin/java-custom", "jdk"]);
  assert.ok(jSpec.target("127.0.0.1:12345", "cd".repeat(32)).args.includes("-Dzcode.jdb.nonce=" + "cd".repeat(32)));

  // 外置 Python：同样同源。
  writeFileSync(join(f.appDir, "files", "cli", "python", "bin", "python-custom"), "elf");
  reg.python = { executable: "bin/python-custom", version: "3.13.99-custom-python", enabled: true };
  writeFileSync(regFile, JSON.stringify(reg));
  const pAvail = externalPythonAvailability(f.appDir);
  assert.equal(pAvail.installed, true);
  assert.equal(pAvail.version, "3.13.99-custom-python");
  const pSpec = externalPdbLaunchSpec({
    appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, target: join(f.workspace, "a.py"), args: [],
  });
  assert.deepEqual(pSpec.args.slice(0, 4), ["run", "--program", "bin/python-custom", "python"]);

  // 2) record 显式给了不存在的 executable（即使默认 bin/java、bin/python3.13 仍在磁盘上）：installed=false，server 拒绝且不切换运行时。
  reg.jdk.executable = "bin/java-missing-on-disk";
  reg.python.executable = "bin/python-missing-on-disk";
  writeFileSync(regFile, JSON.stringify(reg));
  assert.equal(externalJdkAvailability(f.appDir).installed, false);
  assert.equal(externalPythonAvailability(f.appDir).installed, false);

  const jserver = createJdbServer({
    workspace: f.workspace,
    availability: () => ({ project: { installed: true, enabled: true, version: "17" }, external: externalJdkAvailability(f.appDir) }),
    adapters: { project: () => { throw new Error("must not fall back to project JDK"); }, external: () => { throw new Error("must not spawn missing external"); } },
  });
  const jOut = await jserver.callTool("jdb_start", { runtime: "external", mainClass: "GuardDemo", classPath: [f.classes] });
  assert.equal(jOut.isError, true);
  assert.equal(jserver.hasSession(), false);
  await jserver.close();

  const pserver = createPdbServer({
    workspace: f.workspace,
    availability: () => ({ builtin: { installed: true, enabled: true, version: "3.13" }, external: externalPythonAvailability(f.appDir) }),
    adapters: { builtin: () => { throw new Error("must not fall back to builtin python"); }, external: () => { throw new Error("must not spawn missing external python"); } },
  });
  const targetPy = join(f.workspace, "a.py");
  writeFileSync(targetPy, "x = 1\n");
  const pOut = await pserver.callTool("pdb_start", { runtime: "external", path: targetPy });
  assert.equal(pOut.isError, true);
  assert.equal(pserver.hasSession(), false);
  await pserver.close();

  // 3) 非法 executable 路径字符串：availability 标 runtime.badExecutable，launch spec 直接抛错，绝不回退 catalog executable。
  for (const bad of ["../escape/java", "/abs/java", "bin//java", "bin/./../java", "bin\\java", "bin/java\n", "", "x".repeat(513), null, 123, {}]) {
    reg.jdk = { executable: bad, version: "21", enabled: true };
    reg.python = { executable: bad, version: "3.13", enabled: true };
    writeFileSync(regFile, JSON.stringify(reg));
    assert.equal(externalJdkAvailability(f.appDir).installed, false, `jdk executable=${JSON.stringify(bad)} 不得视为已安装`);
    assert.equal(externalJdkAvailability(f.appDir).code, "runtime.badExecutable");
    assert.equal(externalPythonAvailability(f.appDir).installed, false, `python executable=${JSON.stringify(bad)} 不得视为已安装`);
    assert.equal(externalPythonAvailability(f.appDir).code, "runtime.badExecutable");
    assert.throws(() => externalJdbLaunchSpecs({
      appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, classPath: [f.classes], mainClass: "GuardDemo", args: [],
    }), /executable/);
    assert.throws(() => externalPdbLaunchSpec({
      appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, target: targetPy, args: [],
    }), /executable/);
  }

  // 4) 项目运行时版本取 marker.version（与 markerMatches 是否通过无关都从 marker 读；marker 不匹配时 installed=false）。
  const customMarker = { ...f.marker, version: "17.0.88-custom-marker" };
  writeFileSync(join(f.projectJdkDir, ".zcode-dep.json"), JSON.stringify(customMarker));
  const projAvail = jdbAvailability({ appDir: f.appDir, workspace: f.workspace }).project;
  assert.equal(projAvail.version, "17.0.88-custom-marker");
  writeFileSync(join(f.projectJdkDir, ".zcode-dep.json"), JSON.stringify(f.marker));
  const projRestored = jdbAvailability({ appDir: f.appDir, workspace: f.workspace });
  assert.equal(projRestored.project.installed, true);
  assert.equal(projRestored.project.version, f.marker.version);
  assert.equal(pdbAvailability({ appDir: f.appDir }).builtin.version, "3.13");
});

test("P2 class 头只读前 10 字节与大小上限：稀疏超大文件、<10B、目录、软链全拒绝且预检阶段拦截不 spawn", async () => {
  const f = setup();
  const goodHeader = Buffer.alloc(10);
  goodHeader.writeUInt32BE(0xcafebabe, 0);
  goodHeader.writeUInt16BE(61, 6);
  const goodFile = join(f.classes, "HeaderOk.class");
  writeFileSync(goodFile, goodHeader);
  assert.equal(readClassHeaderMajor(goodFile, "project"), 61);

  // 稀疏超大文件（>32MiB）不占真实磁盘但 lstat size 超限，立即拒绝。
  const huge = join(f.classes, "Huge.class");
  writeFileSync(huge, goodHeader);
  truncateSync(huge, MAX_CLASS_FILE_BYTES + 1);
  assert.throws(() => readClassHeaderMajor(huge, "project"), /大小不合法/);

  // 整 32MiB 边界允许读前 10 字节。
  truncateSync(huge, MAX_CLASS_FILE_BYTES);
  assert.equal(readClassHeaderMajor(huge, "project"), 61);

  const tiny = join(f.classes, "Tiny.class");
  writeFileSync(tiny, Buffer.alloc(9));
  assert.throws(() => readClassHeaderMajor(tiny, "project"), /大小不合法/);

  const dirClass = join(f.classes, "Dir.class");
  mkdirSync(dirClass);
  assert.throws(() => readClassHeaderMajor(dirClass, "project"), /普通文件/);

  const linkClass = join(f.classes, "Link.class");
  symlinkSync(goodFile, linkClass);
  assert.throws(() => readClassHeaderMajor(linkClass, "project"), /普通文件/);

  // server 层 jdb_start 预检：超大 .class 在适配器被调用前就被拒绝。
  const hugeDir = join(f.workspace, "huge-classes");
  mkdirSync(hugeDir, { recursive: true });
  const mainHuge = join(hugeDir, "HugeMain.class");
  writeFileSync(mainHuge, goodHeader);
  truncateSync(mainHuge, MAX_CLASS_FILE_BYTES * 2);
  let adapterCalls = 0;
  const server = createJdbServer({
    workspace: f.workspace,
    availability: { project: { installed: true, enabled: true, version: "17" } },
    adapters: { project: async () => { adapterCalls += 1; throw new Error("should not spawn"); } },
  });
  try {
    const res = await server.callTool("jdb_start", { runtime: "project", mainClass: "HugeMain", classPath: [hugeDir] });
    assert.equal(res.isError, true);
    assert.match(res.text, /大小不合法/);
    assert.equal(adapterCalls, 0, "class 超限必须在 spawn 适配器前拦截");
  } finally {
    await server.close();
  }
});
