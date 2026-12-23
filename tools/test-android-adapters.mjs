import test from "node:test";
import net from "node:net";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createPdbServer } from "../engine/pdb/server.mjs";
import { createJdbServer } from "../engine/jdb/server.mjs";
import {
  externalPdbLaunchSpec, pdbAvailability, startExternalPdb,
} from "../engine/pdb/runtimes.mjs";
import {
  externalJdbLaunchSpecs, jdbAvailability, jdbDependencyRoots, projectJdbLaunchSpecs,
  startExternalJdb, startProjectJdb,
} from "../engine/jdb/runtimes.mjs";
import { depById, depDir, depsRoot } from "../engine/project-deps.mjs";
import { setDisabled } from "../engine/cli/state.mjs";
import {
  ENGINE_DIR, JDB_JAR, PDB_DRIVER, groupAlive, makeFakeNativeDir, makeTempDir, pidAlive, resolveJdkHome, resolvePython, sleep, waitUntil, writeProjectGuardFixture,
} from "./lib/debug-test-env.mjs";

function parseJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function setupFixture(t) {
  const base = makeTempDir("zc-android-adapters-");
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
  copyFileSync(PDB_DRIVER, join(appDir, "files", "cli", "python", "zcode-debug", "driver.py"));
  copyFileSync(JDB_JAR, join(appDir, "files", "cli", "jdk", "zcode-debug", "jdb.jar"));
  writeFileSync(join(appDir, "files", "cli", "python", "bin", "python3.13"), "elf-placeholder");
  writeFileSync(join(appDir, "files", "cli", "jdk", "bin", "java"), "elf-placeholder");
  writeFileSync(join(appDir, "files", "cli", "registry.json"), JSON.stringify({
    python: { executable: "bin/python3.13", version: "3.13.18", enabled: true },
    jdk: { executable: "bin/java", version: "21.0.13.1", enabled: true },
  }));

  // 项目 JDK 目录（带与清单匹配的安装标记与 lib/libjdwp.so）。
  const depOpts = { home: join(appDir, "files", "home"), cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } };
  const jdkDep = depById("jdk");
  const projectJdkDir = depDir("jdk", depOpts);
  mkdirSync(join(projectJdkDir, "lib"), { recursive: true });
  writeFileSync(join(projectJdkDir, "lib", "libjdwp.so"), "jdwp-marker");
  writeFileSync(join(projectJdkDir, ".zcode-dep.json"), JSON.stringify({ version: jdkDep.version, sha256: jdkDep.sha256 }));

  const { logZctool, logJava } = makeFakeNativeDir({
    nativeDir, appDir, python, java21: join(java21, "java"), java17: join(java17, "java"),
  });
  const guard = writeProjectGuardFixture(nativeDir, appDir);
  return { base, appDir, nativeDir, workspace, logZctool, logJava, projectJdkDir, python, java17, java21, guardLib: guard.guardLib, guardRules: guard.guardRules };
}

test("外置 PDB 适配器：libzctool 参数、fd3 透传、程序 args 在 -- 后透传不改驱动配置", async () => {
  const f = setupFixture();
  const target = join(f.workspace, "argv_test.py");
  writeFileSync(target, [
    "import json, os, subprocess, sys",
    "val = 7",
    "print('ARGV_JSON=' + json.dumps(sys.argv, ensure_ascii=False))",
    "print('PROJ_DIR=' + str(os.environ.get('ZCODE_PROJECT_DIR')))",
    "print('FD3_INHERIT=' + str(os.get_inheritable(3)))",
    "child_lines = ['import os', 'try:', '    os.fstat(3)', '    r = \"open\"', 'except OSError as e:', '    r = \"closed:\" + str(e.errno)', 'print(\"CHILD_FD3=\" + r)']",
    "child_code = chr(10).join(child_lines)",
    "p = subprocess.run([sys.executable, '-c', child_code], close_fds=False, capture_output=True, text=True, timeout=10)",
    "print('CHILD_STDOUT=' + p.stdout.strip())",
    "",
  ].join("\n"));
  const programArgs = ["--workspace", "/evil/other", "--target", "/evil/target.py", "-Xmx999", "中文参数"];
  const spec = externalPdbLaunchSpec({
    appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, target, args: programArgs,
  });
  assert.equal(spec.command, join(f.nativeDir, "libzctool.so"));
  assert.deepEqual(spec.args, [
    "run", "--program", "bin/python3.13", "python",
    join(f.appDir, "files", "cli", "python", "zcode-debug", "driver.py"),
    "--workspace", f.workspace, "--target", target, "--", ...programArgs,
  ]);
  assert.equal(spec.options.controlFd, 3);
  assert.equal(spec.options.cwd, f.workspace);
  assert.equal(spec.options.env.ZCODE_PROJECT_DIR, f.workspace);
  assert.equal(spec.options.env.ZCODE_PYTHON_BRIDGE_TOKEN, undefined);

  const session = await startExternalPdb({
    appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, target, args: programArgs,
  });
  try {
    assert.equal(session.closed, false);
    await session.call("break", { path: target, line: 3 });
    await session.call("continue");
    const first = await session.waitEvent("stopped");
    assert.equal(first.line, 1);
    await session.call("continue");
    const hit = await session.waitEvent("stopped");
    assert.equal(hit.line, 3);
    assert.equal((await session.call("locals")).val.value, 7);
    await session.call("continue");
    const exited = await session.waitEvent("exited");
    assert.equal(exited.code, 0);
    const out = await session.readOutput();
    const argvLine = out.stdout.split("\n").find((l) => l.startsWith("ARGV_JSON="));
    assert.ok(argvLine, `未拿到目标 sys.argv 输出：${out.stdout}; stderr=${out.stderr}`);
    const gotArgv = JSON.parse(argvLine.slice("ARGV_JSON=".length));
    assert.deepEqual(gotArgv, [target, ...programArgs], "脚本 sys.argv 必须原样收到 -- 之后的参数，且驱动 --workspace 未被覆盖");
    assert.ok(out.stdout.includes(`PROJ_DIR=${f.workspace}`));
    assert.ok(out.stdout.includes("FD3_INHERIT=False"), `driver 必须把 fd3 设为不可继承：${out.stdout}`);
    assert.ok(out.stdout.includes("CHILD_STDOUT=CHILD_FD3=closed:9"), `close_fds=False 的子进程也不该继承调试控制 fd3：${out.stdout}`);
  } finally {
    const pgid = session.pgid;
    await session.close();
    assert.equal(groupAlive(pgid), false);
  }

  const logs = parseJsonl(f.logZctool);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].fd3, true, "外置 Python 启动必须透传 fd3");
  assert.equal(logs[0].args[1], "bin/python3.13");
  assert.equal(logs[0].args[2], "python");
  assert.equal(logs[0].ZCODE_PROJECT_DIR, f.workspace);
  assert.equal(logs[0].ZCODE_PYTHON_BRIDGE_TOKEN, null);
});

test("项目 JDK 适配器（libzcjava）：固定 helper/目标 argv、干净环境（抗毒 env）与 JVM 参数边界", async () => {
  const f = setupFixture();
  const classes = join(f.workspace, "classes");
  mkdirSync(classes, { recursive: true });
  const src = join(f.workspace, "Demo.java");
  writeFileSync(src, [
    "public class Demo {",
    "  public static void main(String[] args) {",
    "    int local = 7;",
    "    System.out.println(\"ARGS=\" + java.util.Arrays.toString(args));",
    "  }",
    "}",
    "",
  ].join("\n"));
  execFileSync(join(f.java17, "javac"), ["--release", "17", "-g", "-d", classes, src]);

  const programArgs = ["-Xmx9999", "-Dfoo=bar", "-agentlib:jdwp=server=y", "hello"];
  const specs = projectJdbLaunchSpecs({
    appDir: f.appDir, nativeDir: f.nativeDir, engineDir: ENGINE_DIR,
    workspace: f.workspace, classPath: [classes], mainClass: "Demo", args: programArgs,
  });
  assert.deepEqual(specs.helper.args, ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", join(ENGINE_DIR, "jdb", "jdb.jar"), "ZcodeJdbDriver"]);

  const poisonEnv = {
    ...process.env,
    ZCODE_JAVA_CHECK: "1",
    ZCODE_JAVA_XMX: "2048m",
    ZCODE_JAVA_BUDGET_MB: "1",
    LD_PRELOAD: "/tmp/poison.so",
    ZCODE_GUARD_RULES: "/tmp/poison-rules.json",
    ZCODE_GUARD_MODE: "observe",
    LD_LIBRARY_PATH: "/tmp/poison-lib",
    CLASSPATH: "/tmp/poison",
  };
  const session = await startProjectJdb({
    appDir: f.appDir, nativeDir: f.nativeDir, engineDir: ENGINE_DIR,
    workspace: f.workspace, classPath: [classes], mainClass: "Demo", args: programArgs, env: poisonEnv,
  });
  try {
    await session.call("break", { className: "Demo", line: 3 });
    await session.call("continue");
    const st = await session.waitEvent("stopped");
    assert.equal(st.location.line, 3);
    await session.call("next");
    await session.waitEvent("stopped", (e) => e.location?.line === 4);
    assert.equal((await session.call("locals")).local.value, 7);
    await session.call("continue");
    await session.waitEvent("exited");
    const out = await session.readOutput();
    assert.match(out.stdout, /ARGS=\[-Xmx9999, -Dfoo=bar, -agentlib:jdwp=server=y, hello\]/);
  } finally {
    await session.close();
  }

  const calls = parseJsonl(f.logJava);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.env.ZCODE_JAVA_CHECK, null, "ZCODE_JAVA_CHECK 不得漏进受控 JVM");
    assert.equal(call.env.ZCODE_JAVA_XMX, null);
    assert.equal(call.env.ZCODE_JAVA_BUDGET_MB, null);
    // P0-1：LD_PRELOAD 必须是可信 nativeDir 下的 libzcguard.so（绝不是外部毒 env 的 /tmp/poison.so，也不能是 null）。
    assert.equal(call.env.LD_PRELOAD, f.guardLib, "目标 JVM/helper 必须带可信原生护栏库");
    assert.equal(call.env.ZCODE_GUARD_RULES, f.guardRules, "必须带精确可信路径的护栏规则");
    assert.equal(call.env.ZCODE_GUARD_MODE, "enforce", "强制 enforce 模式，外部 observe 毒 env 不得生效");
    assert.equal(call.env.LD_LIBRARY_PATH, null);
    assert.equal(call.env.CLASSPATH, null);
    assert.equal(call.env.ZCODE_JAVA_TOOL, "java");
    assert.equal(call.env.ZCODE_JDK_HOME, f.projectJdkDir);
    assert.equal(call.env.ZCODE_PROJECT_DIR, f.workspace);
  }
  const helper = calls.find((c) => c.args.includes("ZcodeJdbDriver"));
  const targetCall = calls.find((c) => c.args.some((a) => a.startsWith("-agentlib:jdwp")));
  assert.ok(helper && targetCall);
  assert.deepEqual(helper.args, ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", join(ENGINE_DIR, "jdb", "jdb.jar"), "ZcodeJdbDriver"]);
  assert.equal(targetCall.args[0], "-Xmx512m");
  assert.equal(targetCall.args[1], "-Dzcode.jdb.nonce=<redacted>", "目标 JVM 必须以 -Dzcode.jdb.nonce 注入会话 nonce");
  assert.match(targetCall.args[2], /^-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127\.0\.0\.1:[0-9]+$/);
  assert.deepEqual(targetCall.args.slice(3, 6), ["-cp", classes, "Demo"]);
  assert.deepEqual(targetCall.args.slice(6), programArgs, "程序参数严格在 mainClass 之后");
  assert.doesNotMatch(readFileSync(f.logJava, "utf8"), /nonce=[0-9a-f]{64}/, "测试启动日志也不得记录真实 nonce 值");

  // helper 与目标监听端口已随 close 回收：连该端口必须失败。
  const port = Number(targetCall.args[2].split(":").pop());
  const connectResult = await new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => { s.destroy(); resolve("timeout"); }, 1000);
    s.once("connect", () => { clearTimeout(timer); s.destroy(); resolve("connected"); });
    s.once("error", (err) => { clearTimeout(timer); resolve(`error:${err.code}`); });
  });
  assert.equal(connectResult, "error:ECONNREFUSED", `close 后 JDWP 端口仍在监听？${connectResult}`);
});

test("外置 JDK 适配器（libzctool jdk）：JVM 参数不被 main 参数挤掉、fd3 不用于 JDB、双运行时边界", async () => {
  const f = setupFixture();
  const classes = join(f.workspace, "classes");
  mkdirSync(classes, { recursive: true });
  const src = join(f.workspace, "ExtDemo.java");
  writeFileSync(src, [
    "public class ExtDemo {",
    "  public static void main(String[] args) {",
    "    int local = 21;",
    "    System.out.println(\"EXT_LOCAL=\" + local);",
    "  }",
    "}",
    "",
  ].join("\n"));
  execFileSync(join(f.java21, "javac"), ["--release", "17", "-g", "-d", classes, src]);

  const programArgs = ["-Xmx9999", "-agentlib:bad"];
  const specs = externalJdbLaunchSpecs({
    appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, classPath: [classes], mainClass: "ExtDemo", args: programArgs,
  });
  const hArgs = specs.helper.args;
  const testNonce = "ab".repeat(32);
  const tArgs = specs.target("127.0.0.1:12345", testNonce).args;
  assert.ok(tArgs.includes(`-Dzcode.jdb.nonce=${testNonce}`), "外置目标同样通过 -Dzcode.jdb.nonce 注入会话 nonce");
  assert.ok(tArgs.indexOf(`-Dzcode.jdb.nonce=${testNonce}`) < tArgs.indexOf("-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:12345"), "nonce 系统属性必须在 -agentlib 前传给 JVM");
  assert.throws(() => specs.target("127.0.0.1:12345"), /nonce/);
  assert.throws(() => specs.target("127.0.0.1:12345", "short"), /nonce/);
  assert.deepEqual(hArgs.slice(0, 4), ["run", "--program", "bin/java", "jdk"]);
  assert.equal(hArgs.filter((a) => a.startsWith("-Xmx")).join(","), "-Xmx256m");
  assert.equal(tArgs.filter((a) => a.startsWith("-Xmx") && a !== "-Xmx9999").join(","), "-Xmx1024m");
  const mainIdx = tArgs.indexOf("ExtDemo");
  assert.ok(tArgs.indexOf("-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:12345") < mainIdx);
  assert.ok(tArgs.indexOf("-Xmx9999") > mainIdx);

  const session = await startExternalJdb({
    appDir: f.appDir, nativeDir: f.nativeDir, workspace: f.workspace, classPath: [classes], mainClass: "ExtDemo", args: programArgs,
  });
  try {
    await session.call("break", { className: "ExtDemo", line: 3 });
    await session.call("continue");
    await session.waitEvent("stopped", (e) => e.location?.line === 3);
    await session.call("next");
    await session.waitEvent("stopped", (e) => e.location?.line === 4);
    assert.equal((await session.call("locals")).local.value, 21);
    await session.call("continue");
    await session.waitEvent("exited");
  } finally {
    await session.close();
  }

  const zcLogs = parseJsonl(f.logZctool);
  assert.equal(zcLogs.length, 2);
  assert.ok(zcLogs.every((l) => l.fd3 === false), "JDI helper 控制走 fd1，fd3 不应被额外占用");
  assert.ok(zcLogs.every((l) => l.LC_ALL === "C.UTF-8"));
  assert.ok(zcLogs.every((l) => l.ZCODE_PROJECT_DIR === f.workspace));
});

test("可用性/无回退/项目依赖根与 ambient ZCODE_PROJECT_DIR 隔离", async () => {
  const f = setupFixture();
  // 外部进程 env 故意放一个别的工作区 ZCODE_PROJECT_DIR：jdbDependencyRoots / jdbAvailability 必须按传入 workspace 算。
  const oldEnvProj = process.env.ZCODE_PROJECT_DIR;
  process.env.ZCODE_PROJECT_DIR = "/tmp/should-not-be-used-project";
  try {
    const bucket = dirname(depsRoot({ home: join(f.appDir, "files", "home"), cwd: f.workspace, env: { ZCODE_PROJECT_DIR: f.workspace } }));
    const expectedBucket = dirname(depsRoot({ home: join(f.appDir, "files", "home"), cwd: f.workspace, env: { ZCODE_PROJECT_DIR: f.workspace } }));
    assert.equal(bucket, expectedBucket);
    mkdirSync(join(bucket, "jdk-cache", "maven-repository"), { recursive: true });
    mkdirSync(join(bucket, "jdk-cache", "gradle-home"), { recursive: true });
    mkdirSync(join(bucket, "gradle-home"), { recursive: true });
    writeFileSync(join(bucket, "jdk-cache", "ext-dep.jar"), "jar");
    writeFileSync(join(bucket, "gradle-home", "proj-dep.jar"), "jar");

    const pAvail = pdbAvailability({ appDir: f.appDir, workspace: f.workspace });
    assert.equal(pAvail.builtin.installed, true);
    assert.equal(pAvail.external.installed, true);
    assert.equal(pAvail.external.enabled, true);

    const jAvail = jdbAvailability({ appDir: f.appDir, workspace: f.workspace });
    assert.equal(jAvail.project.installed, true, "项目 JDK 标记与 libjdwp 都在时应可用");
    assert.equal(jAvail.external.installed, true);

    // 依赖根收窄：外置只认 jdk-cache 下明确的 gradle-home / maven-repository（不是 jdk-cache 根本身，也不是项目 deps）；
    // 项目只认 deps 根与 gradle-home（绝不认整个 bucket，也不含 jdb-tmp / python-debug-*）。
    const extRoots = jdbDependencyRoots({ appDir: f.appDir, workspace: f.workspace, runtime: "external" });
    assert.ok(extRoots.every((r) => r.startsWith(join(bucket, "jdk-cache") + "/") && !r.endsWith("jdk-cache")));
    assert.ok(extRoots.some((r) => r.endsWith("jdk-cache/maven-repository")));
    assert.ok(extRoots.some((r) => r.endsWith("jdk-cache/gradle-home")));
    const projRoots = jdbDependencyRoots({ appDir: f.appDir, workspace: f.workspace, runtime: "project" });
    assert.ok(projRoots.includes(depsRoot({ home: join(f.appDir, "files", "home"), cwd: f.workspace, env: { ZCODE_PROJECT_DIR: f.workspace } })));
    assert.ok(projRoots.includes(join(bucket, "gradle-home")));
    assert.ok(!projRoots.includes(bucket), "project 依赖根不能再包含整个项目 bucket");

    // 停用外置 Python/JDK 后 enabled 变 false，start 明确拒绝且不切换运行时。
    setDisabled(f.appDir, "python", true);
    setDisabled(f.appDir, "jdk", true);
    assert.equal(pdbAvailability({ appDir: f.appDir, workspace: f.workspace }).external.enabled, false);
    assert.equal(jdbAvailability({ appDir: f.appDir, workspace: f.workspace }).external.enabled, false);
    setDisabled(f.appDir, "python", false);
    setDisabled(f.appDir, "jdk", false);

    // 项目缺 libjdwp.so：availability 明确报补库指引（runtime.missingJdwp），不说成未装 JDK 更不切外置。
    rmSync(join(f.projectJdkDir, "lib", "libjdwp.so"));
    const missing = jdbAvailability({ appDir: f.appDir, workspace: f.workspace });
    assert.equal(missing.project.installed, false);
    const jserver = createJdbServer({
      workspace: f.workspace,
      availability: () => missing,
      dependencyRoots: () => [],
      adapters: {
        project: () => { throw new Error("should not spawn project JVM without libjdwp"); },
        external: () => { throw new Error("must not fall back to external JDK"); },
      },
    });
    const refused = await jserver.callTool("jdb_start", { runtime: "project", mainClass: "ExtDemo", classPath: [join(f.workspace, "classes")] });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /lib\/libjdwp\.so/);
    assert.match(refused.text, /不会切换到其它运行时/);
    await jserver.close();
  } finally {
    if (oldEnvProj === undefined) delete process.env.ZCODE_PROJECT_DIR;
    else process.env.ZCODE_PROJECT_DIR = oldEnvProj;
  }
});
