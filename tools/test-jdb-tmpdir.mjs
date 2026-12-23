import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { createJdbServer } from "../engine/jdb/server.mjs";
import {
  projectJdbLaunchSpecs, startProjectJdb,
} from "../engine/jdb/runtimes.mjs";
import { cleanupJdbSessionTempDir } from "../engine/jdb/process.mjs";
import { depById, depDir, depsRoot } from "../engine/project-deps.mjs";
import {
  ENGINE_DIR, groupAlive, makeFakeNativeDir, makeTempDir, resolveJdkHome, resolvePython, sleep, waitUntil, writeProjectGuardFixture,
} from "./lib/debug-test-env.mjs";

function sha256File(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

function projectDepOpts(appDir, ws) {
  return { home: join(appDir, "files", "home"), cwd: ws, env: { ZCODE_PROJECT_DIR: ws } };
}

function bucketOf(appDir, ws) {
  return dirname(depsRoot(projectDepOpts(appDir, ws)));
}

function makeTmpFixture(nativeMode = "normal") {
  const base = makeTempDir("zc-jdb-tmpdir-");
  const appDir = join(base, "app");
  const engineDir = join(base, "fixture-engine");
  mkdirSync(join(engineDir, "jdb"), { recursive: true });
  copyFileSync(join(ENGINE_DIR, "jdb", "jdb.jar"), join(engineDir, "jdb", "jdb.jar"));
  const nativeDir = join(base, "native");
  const mkProject = (name) => {
    const ws = join(base, name);
    mkdirSync(join(ws, "classes"), { recursive: true });
    const depOpts = projectDepOpts(appDir, ws);
    const jdkDir = depDir("jdk", depOpts);
    mkdirSync(join(jdkDir, "lib"), { recursive: true });
    writeFileSync(join(jdkDir, "lib", "libjdwp.so"), `libjdwp-source-sentinel-${name}`);
    const dep = depById("jdk");
    writeFileSync(join(jdkDir, ".zcode-dep.json"), JSON.stringify({ version: dep.version, sha256: dep.sha256 }));
    writeFileSync(join(ws, "TmpDemo.java"), [
      "public class TmpDemo {",
      "  public static void main(String[] a) {",
      "    String tmp = System.getProperty(\"java.io.tmpdir\");",
      "    System.out.println(\"TARGET_TMP=\" + tmp);",
      "    System.out.println(\"TMP_DONE\");",
      "  }",
      "}",
    ].join("\n"));
    execFileSync(join(resolveJdkHome(17), "bin", "javac"), ["--release", "17", "-g", "-d", join(ws, "classes"), join(ws, "TmpDemo.java")]);
    return { ws, classes: join(ws, "classes"), jdkDir };
  };
  const pA = mkProject("projA");
  const pB = mkProject("projB");
  const pD = mkProject("projD");

  const python = resolvePython();
  const java17 = join(resolveJdkHome(17), "bin", "java");
  const java21 = join(resolveJdkHome(21), "bin", "java");
  const { logJava } = makeFakeNativeDir({ nativeDir, appDir, python, java21, java17 });
  writeProjectGuardFixture(nativeDir, appDir);

  // normal 模式默认用共享夹具的 libzcjava；failTarget 模式用独立 nativeDir 让目标 JVM 启动即 exit 9（不连门岗），helper 正常
  let failNativeDir = null;
  if (nativeMode === "withFail") {
    failNativeDir = join(base, "native-failtarget");
    mkdirSync(failNativeDir, { recursive: true });
    writeFileSync(join(failNativeDir, "libzctool.so"), readFileSync(join(nativeDir, "libzctool.so")));
    writeProjectGuardFixture(failNativeDir, appDir);
    writeFileSync(join(failNativeDir, "libzcjava.so"), [
      "#!/bin/sh",
      'for a in "$@"; do case "$a" in *agentlib:jdwp*) exit 9 ;; esac; done',
      `exec '${java17}' "$@"`,
    ].join("\n"), { mode: 0o755 });
  }

  const baseSpecsArgs = (ws, classDir) => ({
    appDir, nativeDir, engineDir, workspace: ws, classPath: [classDir], mainClass: "TmpDemo", args: [],
  });
  const nonce = "ab".repeat(32);
  void nonce;

  return { base, appDir, engineDir, nativeDir, pA, pB, pD, logJava, failNativeDir, baseSpecsArgs };
}

test("项目 JDB 临时目录：两项目与两会话各自独立桶目录、helper/target TMPDIR 一致且不再用全局 cache/jdb-tmp", () => {
  const f = makeTmpFixture();
  const s1A = projectJdbLaunchSpecs(f.baseSpecsArgs(f.pA.ws, f.pA.classes));
  const s2A = projectJdbLaunchSpecs(f.baseSpecsArgs(f.pA.ws, f.pA.classes));
  const s1B = projectJdbLaunchSpecs(f.baseSpecsArgs(f.pB.ws, f.pB.classes));

  assert.notEqual(s1A.jdkTmp, s2A.jdkTmp, "同一项目两次启动也必须不同会话临时目录");
  assert.notEqual(s1A.jdkTmp, s1B.jdkTmp);
  assert.equal(dirname(s1A.jdkTmp), join(bucketOf(f.appDir, f.pA.ws), "jdb-tmp"), "必须在项目 A 桶的 jdb-tmp 下");
  assert.equal(dirname(s1B.jdkTmp), join(bucketOf(f.appDir, f.pB.ws), "jdb-tmp"), "必须在项目 B 桶的 jdb-tmp 下");
  assert.equal(dirname(s1A.jdkTmp) === dirname(s1B.jdkTmp), false, "两项目 jdb-tmp 父目录不同桶");

  for (const sp of [s1A, s2A, s1B]) {
    assert.equal(sp.helper.options.env.TMPDIR, sp.jdkTmp);
    assert.equal(sp.target("127.0.0.1:23456", "ab".repeat(32)).options.env.TMPDIR, sp.jdkTmp);
    assert.equal(sp.helper.options.env.ZCODE_JDK_TMP, sp.jdkTmp);
    assert.equal(sp.helper.options.env.ZCODE_JDK_TMP, sp.target("127.0.0.1:23456", "ab".repeat(32)).options.env.ZCODE_JDK_TMP);
    assert.equal(existsSync(sp.jdkTmp), true);
  }
  assert.equal(existsSync(join(f.appDir, "files", "cache", "jdb-tmp")), false, "旧全局共享 files/cache/jdb-tmp 不得再被创建");
  for (const sp of [s1A, s2A, s1B]) cleanupJdbSessionTempDir(sp.jdkTmp);
});

test("项目 JDB 临时目录安全：拒 .. / 相对路径 / 软链工作区 / 软链 jdb-tmp 父目录；清理不跟随软链目标、不碰兄弟会话与普通文件", () => {
  const f = makeTmpFixture();
  assert.throws(() => projectJdbLaunchSpecs(f.baseSpecsArgs(f.pA.ws + "/sub/..", f.pA.classes)), /\.\./);
  assert.throws(() => projectJdbLaunchSpecs(f.baseSpecsArgs(".", f.pA.classes)), /绝对/);
  assert.throws(() => projectJdbLaunchSpecs(f.baseSpecsArgs(join(f.pA.ws, "does-not-exist-subdir"), f.pA.classes)), /不存在/);

  const linkWs = join(f.base, "link-ws");
  symlinkSync(f.pA.ws, linkWs);
  assert.throws(() => projectJdbLaunchSpecs(f.baseSpecsArgs(linkWs, f.pA.classes)), /软链|真实/);

  // 项目 B 桶 jdb-tmp 被预置为指向外部哨兵目录的软链：拒绝启动且外部哨兵文件毫发无损
  const bJdbTmpRoot = join(bucketOf(f.appDir, f.pB.ws), "jdb-tmp");
  mkdirSync(dirname(bJdbTmpRoot), { recursive: true });
  const outsideTrap = join(f.base, "outside-trap");
  mkdirSync(outsideTrap, { recursive: true });
  writeFileSync(join(outsideTrap, "keep-me.txt"), "outside-keep");
  symlinkSync(outsideTrap, bJdbTmpRoot);
  assert.throws(() => projectJdbLaunchSpecs(f.baseSpecsArgs(f.pB.ws, f.pB.classes)), /软链|真实/);
  assert.equal(readFileSync(join(outsideTrap, "keep-me.txt"), "utf8"), "outside-keep", "预置软链清理/检查绝不可触达外部目标");
  assert.deepEqual(readdirSync(outsideTrap), ["keep-me.txt"], "软链目标目录里不得创建任何会话临时子目录");

  // cleanupJdbSessionTempDir 自身：父目录非 jdb-tmp 或名字为 .. 一律拒绝
  const aTmpRoot = join(bucketOf(f.appDir, f.pA.ws), "jdb-tmp");
  mkdirSync(aTmpRoot, { recursive: true });
  assert.equal(cleanupJdbSessionTempDir(f.pA.jdkDir), false);
  assert.equal(cleanupJdbSessionTempDir(aTmpRoot + "/.."), false);
  assert.equal(existsSync(f.pA.jdkDir), true);

  // 兄弟会话目录 + 外部目标目录：清理一个软链会话项绝不触达兄弟目录或软链目标
  const keepSibling = join(aTmpRoot, "keep-sibling-1234");
  mkdirSync(keepSibling);
  writeFileSync(join(keepSibling, "sibling.txt"), "keep-sibling");
  const outsideTarget = join(f.base, "outside-target");
  mkdirSync(outsideTarget);
  writeFileSync(join(outsideTarget, "sentinel.txt"), "sentinel-keep");
  const linkSession = join(aTmpRoot, "link-session-1234");
  symlinkSync(outsideTarget, linkSession);
  assert.equal(cleanupJdbSessionTempDir(linkSession), true);
  assert.equal(existsSync(linkSession), false, "软链会话项本身已移除");
  assert.equal(readFileSync(join(outsideTarget, "sentinel.txt"), "utf8"), "sentinel-keep", "rm/unlink 绝不可跟随软链删掉外部目标文件");
  assert.equal(readFileSync(join(keepSibling, "sibling.txt"), "utf8"), "keep-sibling", "兄弟会话目录不得被清理");
  assert.equal(existsSync(aTmpRoot), true, "仍有兄弟会话目录时父 jdb-tmp 必须保留");

  // 普通文件同名路径不被当目录删掉；空父目录随后可安全 rmdir
  const plainFilePath = join(aTmpRoot, "plainfile-123456");
  writeFileSync(plainFilePath, "not-a-dir");
  assert.equal(cleanupJdbSessionTempDir(plainFilePath), false);
  assert.equal(existsSync(plainFilePath), true);
  assert.equal(cleanupJdbSessionTempDir(keepSibling), true);
  assert.equal(existsSync(keepSibling), false);
});

test("项目 JDB 正常结束 + close / closeSync 清理：只删本会话目录、两组进程回收、依赖源文件不变", { timeout: 90_000 }, async (t) => {
  const f = makeTmpFixture();
  const depFile = join(f.pA.jdkDir, ".zcode-dep.json");
  const jdwpLib = join(f.pA.jdkDir, "lib", "libjdwp.so");
  const depHashBefore = sha256File(depFile);
  const libHashBefore = sha256File(jdwpLib);

  const sA1 = await startProjectJdb(f.baseSpecsArgs(f.pA.ws, f.pA.classes));
  const sA2 = await startProjectJdb(f.baseSpecsArgs(f.pA.ws, f.pA.classes));
  const sB1 = await startProjectJdb(f.baseSpecsArgs(f.pB.ws, f.pB.classes));
  t.after(() => { sA1.closeSync(); sA2.closeSync(); sB1.closeSync(); });

  assert.equal(new Set([sA1.sessionTempDir, sA2.sessionTempDir, sB1.sessionTempDir]).size, 3, "三个并发会话临时目录互不相同");
  for (const s of [sA1, sA2, sB1]) assert.equal(existsSync(s.sessionTempDir), true);

  // sA1 正常跑到目标退出，再 close 收尾：两组进程死后本会话目录消失，sA2 与 sB1 目录原样保留
  await sA1.call("continue");
  await sA1.waitEvent("exited", () => true, 10_000);
  const groupsA1 = [sA1.helper.pgid, sA1.target.pid];
  await sA1.close();
  assert.equal(existsSync(sA1.sessionTempDir), false, "close 后本会话目录必须清理");
  assert.equal(existsSync(sA2.sessionTempDir), true, "sA2 会话目录不得被 sA1 清理碰掉");
  assert.equal(existsSync(sB1.sessionTempDir), true, "sB1 会话目录不得被 sA1 清理碰掉");
  for (const g of groupsA1) assert.equal(groupAlive(g), false, `进程组 ${g} 必须已回收`);

  // sA2 用 closeSync 同步收尾：目录同步删除，其它会话不受影响
  const groupsA2 = [sA2.helper.pgid, sA2.target.pid];
  const originalKill = process.kill;
  const groupKills = [];
  let returned = false;
  process.kill = (pid, signal) => {
    if ((signal === "SIGKILL" || signal === 9) && groupsA2.includes(-pid)) {
      groupKills.push({ pgid: -pid, phase: returned ? "after-return" : "before-return" });
    }
    return originalKill.call(process, pid, signal);
  };
  try {
    sA2.closeSync("test closeSync cleanup");
    returned = true;
  } finally {
    process.kill = originalKill;
  }
  assert.deepEqual(
    groupKills.map((item) => item.pgid).sort((a, b) => a - b),
    [...groupsA2].sort((a, b) => a - b),
    "closeSync 必须在返回前向 helper 与 target 两个进程组发 SIGKILL",
  );
  assert.ok(groupKills.every((item) => item.phase === "before-return"));
  assert.equal(existsSync(sA2.sessionTempDir), false, "closeSync 后本会话目录必须同步清理");
  assert.equal(existsSync(sB1.sessionTempDir), true);
  await waitUntil(() => groupsA2.every((g) => !groupAlive(g)), 5000, "closeSync 后 helper/target 进程组完全消失");
  for (const g of groupsA2) assert.equal(groupAlive(g), false);

  // sB1 也跑到退出后 close：两组进程死、目录清理，全部项目 jdb-tmp 空壳由 rmdirSync 安全移除（不递归删桶）
  await sB1.call("continue");
  await sB1.waitEvent("exited", () => true, 10_000);
  const groupsB1 = [sB1.helper.pgid, sB1.target.pid];
  await sB1.close();
  assert.equal(existsSync(sB1.sessionTempDir), false);
  for (const g of groupsB1) assert.equal(groupAlive(g), false);

  assert.equal(sha256File(depFile), depHashBefore, "项目依赖标记文件内容不得改变");
  assert.equal(sha256File(jdwpLib), libHashBefore, "项目 libjdwp.so 依赖源文件不得改变");
  assert.equal(existsSync(dirname(bucketOf(f.appDir, f.pA.ws))), true, "项目桶本身保留不删");
});

test("项目 JDB 失败与异常清理：libjdwp 缺失抛错清理、startProjectJdb 在目标连接前退出时清理本会话且不碰预存目录", { timeout: 60_000 }, async () => {
  const f = makeTmpFixture("withFail");
  // 1) libjdwp 缺失：projectJdbLaunchSpecs 已建会话目录，随后 libjdwp 检查抛错 -> catch 必须清掉
  const dJdkDir = f.pD.jdkDir;
  const dLib = join(dJdkDir, "lib", "libjdwp.so");
  const savedLib = readFileSync(dLib);
  writeFileSync(dLib, savedLib); // ensure exists
  const dTmpRoot = join(bucketOf(f.appDir, f.pD.ws), "jdb-tmp");
  assert.ok(!existsSync(dTmpRoot) || readdirSync(dTmpRoot).length === 0);
  const { unlinkSync } = await import("node:fs");
  unlinkSync(dLib);
  await assert.rejects(startProjectJdb(f.baseSpecsArgs(f.pD.ws, f.pD.classes)), /libjdwp\.so/);
  assert.ok(!existsSync(dTmpRoot) || readdirSync(dTmpRoot).length === 0, "libjdwp 缺失抛错后本会话临时目录必须清理");
  writeFileSync(dLib, savedLib);

  // 2) 在目标桶 jdb-tmp 里预放一个其它会话目录，目标 JVM 启动即 exit 9（startJdbProcess 抛错）：
  // 本会话临时目录全清、预存其它会话目录保留、依赖源文件不变、helper 组回收。
  const eWsDir = join(f.base, "projE");
  mkdirSync(join(eWsDir, "classes"), { recursive: true });
  const eDepOpts = projectDepOpts(f.appDir, eWsDir);
  const eJdkDir = depDir("jdk", eDepOpts);
  mkdirSync(join(eJdkDir, "lib"), { recursive: true });
  writeFileSync(join(eJdkDir, "lib", "libjdwp.so"), "libjdwp-E-source");
  writeFileSync(join(eJdkDir, ".zcode-dep.json"), JSON.stringify({ version: "17", sha256: "x" }));
  writeFileSync(join(eWsDir, "classes", "Dummy.class"), Buffer.alloc(10));
  const eTmpRoot = join(bucketOf(f.appDir, eWsDir), "jdb-tmp");
  mkdirSync(eTmpRoot, { recursive: true });
  const preOther = join(eTmpRoot, "preexisting-session-dir");
  mkdirSync(preOther);
  writeFileSync(join(preOther, "other.txt"), "other-session-keep");

  await assert.rejects(startProjectJdb({
    appDir: f.appDir, nativeDir: f.failNativeDir, engineDir: f.engineDir,
    workspace: eWsDir, classPath: [join(eWsDir, "classes")], mainClass: "Dummy", args: [],
  }), /提前退出|错误|退出/);

  const left = existsSync(eTmpRoot) ? readdirSync(eTmpRoot).sort() : [];
  assert.deepEqual(left, ["preexisting-session-dir"], `失败清理只能删掉本会话目录，实际剩余=${JSON.stringify(left)}`);
  assert.equal(readFileSync(join(preOther, "other.txt"), "utf8"), "other-session-keep");
  assert.equal(readFileSync(join(eJdkDir, "lib", "libjdwp.so"), "utf8"), "libjdwp-E-source");

  // helper java 进程不得残留（命令里带 engine jdb.jar 的 ZcodeJdbDriver 检查本测试时段无新增残留由 closeSync 已保证）
  const ps = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout;
  const helperLines = ps.split("\n").filter((l) => l.includes("ZcodeJdbDriver") && l.includes(f.engineDir));
  assert.deepEqual(helperLines, [], "失败后 helper JVM 不得残留");
});


test("P1-1 appDir 带软链祖先（模拟 /data/user/0 -> /data/data）：统一 appReal 构造成功、realpath 一致、正常结束零残留、startProjectJdb 把 specs 包进 try", { timeout: 90_000 }, async (t) => {
  const base = makeTempDir("zc-appdir-sym-");
  const realData = join(base, "data-data-real");
  const realApp = join(realData, "app");
  mkdirSync(realApp, { recursive: true });
  const realNative = join(base, "native-real");
  const linkUser0 = join(base, "link-user-0"); // 模拟 /data/user/0 软链指向真实 /data/data
  symlinkSync(realData, linkUser0);
  const symlinkAppDir = join(linkUser0, "app"); // 带软链祖先的原始 appDir
  assert.notEqual(symlinkAppDir, realApp);


  writeProjectGuardFixture(realNative, realApp);
  const ws = join(base, "real-ws");
  mkdirSync(join(ws, "classes"), { recursive: true });
  // 注意 projectDepOptions 的 home 在真实布局下为 <appReal>/files/home（depDir 哈希只由 ws 决定，home 随 appReal 一致）
  const depOpts = { home: join(realApp, "files", "home"), cwd: ws, env: { ZCODE_PROJECT_DIR: ws } };
  const jdkDir = depDir("jdk", depOpts);
  mkdirSync(join(jdkDir, "lib"), { recursive: true });
  writeFileSync(join(jdkDir, "lib", "libjdwp.so"), "libjdwp-sym-sentinel");
  const dep = depById("jdk");
  writeFileSync(join(jdkDir, ".zcode-dep.json"), JSON.stringify({ version: dep.version, sha256: dep.sha256 }));
  const libHashBefore = sha256File(join(jdkDir, "lib", "libjdwp.so"));

  writeFileSync(join(ws, "SymTmp.java"), [
    "public class SymTmp {",
    "  public static void main(String[] a) {",
    "    System.out.println(\"SYMTMP=\" + System.getProperty(\"java.io.tmpdir\"));",
    "    System.out.println(\"SYM_DONE\");",
    "  }",
    "}",
  ].join("\n"));
  execFileSync(join(resolveJdkHome(17), "bin", "javac"), ["--release", "17", "-g", "-d", join(ws, "classes"), join(ws, "SymTmp.java")]);

  const py = resolvePython();
  makeFakeNativeDir({ nativeDir: realNative, appDir: realApp, python: py, java21: javaBin(21), java17: javaBin(17) });

  const specs = projectJdbLaunchSpecs({
    appDir: symlinkAppDir, nativeDir: realNative, engineDir: ENGINE_DIR,
    workspace: ws, classPath: [join(ws, "classes")], mainClass: "SymTmp", args: [],
  });
  assert.ok(specs.jdkTmp.startsWith(realApp + "/"), `jdkTmp 必须由 appReal 拼接：${specs.jdkTmp}`);
  assert.ok(!specs.jdkTmp.includes("link-user-0"), `jdkTmp 不得残留软链祖先路径：${specs.jdkTmp}`);
  assert.equal(realpathSync(specs.jdkTmp), specs.jdkTmp, "realpath(jdkTmp) 必须精确等于 jdkTmp");
  assert.equal(specs.helper.options.env.TMPDIR, specs.jdkTmp);
  assert.equal(specs.target("127.0.0.1:23456", "ab".repeat(32)).options.env.TMPDIR, specs.jdkTmp);
  assert.equal(existsSync(specs.jdkTmp), true);
  cleanupJdbSessionTempDir(specs.jdkTmp, specs.jdbTmpRoot);

  const session = await startProjectJdb({
    appDir: symlinkAppDir, nativeDir: realNative, engineDir: ENGINE_DIR,
    workspace: ws, classPath: [join(ws, "classes")], mainClass: "SymTmp", args: [],
  });
  t.after(() => session.closeSync("cleanup"));
  const sessionDir = session.sessionTempDir;
  assert.ok(sessionDir.startsWith(realApp + "/"), "会话临时目录在真实 appReal 下");
  await session.call("continue");
  await session.waitEvent("exited", () => true, 10_000);
  await sleep(80);
  const out = await session.readOutput();
  assert.match(out.stdout, /SYM_DONE/, `目标必须正常跑完：${out.stdout} stderr=${out.stderr}`);
  await session.close();
  assert.equal(existsSync(sessionDir), false, "正常结束后会话临时目录已清理");
  const jdbTmpRoot = join(dirname(depsRoot(depOpts)), "jdb-tmp");
  assert.ok(!existsSync(jdbTmpRoot) || readdirSync(jdbTmpRoot).length === 0, "jdb-tmp 下不得残留空会话目录");
  assert.equal(lstatSync(linkUser0).isSymbolicLink(), true, "软链祖先本身不被改动");
  assert.equal(sha256File(join(jdkDir, "lib", "libjdwp.so")), libHashBefore, "libjdwp 源文件不变");

  // projectJdbLaunchSpecs 放进 try：projectJdbLaunchSpecs 抛错（此处缺护栏规则文件）时外层 catch 也不留任何目录
  const badGuardPath = join(base, "missing-guard-rules.json");
  const tBefore = new Set(existsSync(jdbTmpRoot) ? readdirSync(jdbTmpRoot) : []);
  await assert.rejects(startProjectJdb({
    appDir: symlinkAppDir, nativeDir: realNative, engineDir: ENGINE_DIR, guardRulesPath: badGuardPath,
    workspace: ws, classPath: [join(ws, "classes")], mainClass: "SymTmp", args: [],
  }), /规则文件|护栏/);
  const tAfter = existsSync(jdbTmpRoot) ? readdirSync(jdbTmpRoot).filter((n) => !tBefore.has(n)) : [];
  assert.deepEqual(tAfter, [], `projectJdbLaunchSpecs 抛错后不得新增/残留临时目录：${JSON.stringify(tAfter)}`);

  // mkdir 前检查拦截预置软链目标：目标目录无任何新增文件，软链保持原样
  const fixedId = "preplanted-link-1234";
  const layoutTmpRoot = join(dirname(depsRoot(depOpts)), "jdb-tmp");
  mkdirSync(layoutTmpRoot, { recursive: true });
  const outsideSentinel = join(base, "preplant-outside");
  mkdirSync(outsideSentinel);
  writeFileSync(join(outsideSentinel, "untouched.txt"), "untouched");
  const preLink = join(layoutTmpRoot, fixedId);
  symlinkSync(outsideSentinel, preLink);
  assert.throws(() => projectJdbLaunchSpecs({
    appDir: realApp, nativeDir: realNative, engineDir: ENGINE_DIR, launchId: fixedId,
    workspace: ws, classPath: [join(ws, "classes")], mainClass: "SymTmp", args: [],
  }), /软链|真实/);
  assert.equal(lstatSync(preLink).isSymbolicLink(), true, "mkdir 前拦截不删预置用户软链");
  assert.deepEqual(readdirSync(outsideSentinel), ["untouched.txt"], "预置软链目标目录未被写入任何会话文件");

  // 结构核对：startProjectJdb 的 projectJdbLaunchSpecs 在 try 内；projectJdbLaunchSpecs 的 mkdir 在路径检查之后且后检失败自清
  const src = readFileSync(join(import.meta.dirname, "..", "engine", "jdb", "runtimes.mjs"), "utf8");
  const spjBody = src.slice(src.indexOf("export async function startProjectJdb("), src.indexOf("function projectJdbJdkHome(", src.indexOf("export async function startProjectJdb(")));
  assert.ok(spjBody.indexOf("try {") < spjBody.indexOf("projectJdbLaunchSpecs({"), "startProjectJdb 必须把 projectJdbLaunchSpecs 放在 try 块内");
  const pjBody = src.slice(src.indexOf("export function projectJdbLaunchSpecs("), src.indexOf("/** 外置 JDK 21", src.indexOf("export function projectJdbLaunchSpecs(")));
  assert.ok(pjBody.indexOf("resolveProjectJdbTmpLayout(") < pjBody.indexOf("mkdirSync(jdkTmp"), "必须先做完全部路径检查再 mkdir");
  assert.ok(pjBody.includes("cleanupJdbSessionTempDir(jdkTmp, layout.jdbTmpRoot)"), "mkdir 后检查失败必须自行清本会话目录");

  function javaBin(major) { return join(resolveJdkHome(major), "bin", "java"); }
});

test("P2-2 cleanupJdbSessionTempDir：未传 root 只认严格项目桶结构、传入 root 必须精确匹配；lstat 非 ENOENT（ENOTDIR/EACCES）返回 false", () => {
  const base = makeTempDir("zc-clean-root-");
  const id = "test-launch-1234abcd";

  // 1) 任意 /x/jdb-tmp/<id>（不满足 .zcode/projects/<16hex>/jdb-tmp 结构）：不传 root 一律拒绝递归删除
  const anyRoot = join(base, "arbitrary", "jdb-tmp");
  const anyDir = join(anyRoot, id);
  mkdirSync(anyDir, { recursive: true });
  writeFileSync(join(anyDir, "keep.txt"), "keep");
  assert.equal(cleanupJdbSessionTempDir(anyDir), false, "非项目桶结构未传 root 必须拒绝删除");
  assert.equal(existsSync(join(anyDir, "keep.txt")), true);

  // 显式传入匹配的 expectedRoot 才允许删除该会话子目录，且只删它一个
  const sibling = join(anyRoot, "sibling-session-99");
  mkdirSync(sibling);
  assert.equal(cleanupJdbSessionTempDir(anyDir, anyRoot), true);
  assert.equal(existsSync(anyDir), false);
  assert.equal(existsSync(sibling), true, "传入 root 匹配也只删指定会话目录，兄弟目录保留");

  // 传入错误 expectedRoot（另一个 jdb-tmp）必须拒绝
  const wrongRoot = join(base, "other", "jdb-tmp");
  mkdirSync(wrongRoot, { recursive: true });
  assert.equal(cleanupJdbSessionTempDir(sibling, wrongRoot), false, "expectedRoot 与父目录不精确匹配必须返回 false");
  assert.equal(existsSync(sibling), true);

  // 未传 root 的结构化项目桶路径正例：.zcode/projects/<16hex>/jdb-tmp/<id>
  const structRoot = join(base, ".zcode", "projects", "0123456789abcdef", "jdb-tmp");
  const structDir = join(structRoot, "struct-session-123");
  mkdirSync(structDir, { recursive: true });
  assert.equal(cleanupJdbSessionTempDir(structDir), true, "符合 16hex/projects/.zcode 结构的未传 root 调用允许清理");
  assert.equal(existsSync(structDir), false);

  // ENOENT 返回 true（不存在即视为已清理）
  assert.equal(cleanupJdbSessionTempDir(join(structRoot, "missing-session-123"), structRoot), true);

  // lstat 非 ENOENT：父目录 lstat 遇 ENOTDIR（祖先为普通文件）必须返回 false
  const blockerFile = join(base, "not-a-directory");
  writeFileSync(blockerFile, "file-content");
  const enotdirRoot = join(blockerFile, "jdb-tmp");
  assert.equal(cleanupJdbSessionTempDir(join(enotdirRoot, "launch-enotdir-123"), enotdirRoot), false, "ENOTDIR 不得当作 ENOENT 返回 true");
  assert.equal(readFileSync(blockerFile, "utf8"), "file-content");

  // lstat(p) 非 ENOENT：父目录存在但权限 0o000 使 lstat(子项) 抛 EACCES -> 必须返回 false 且文件仍在（非 root 环境测）
  if (typeof process.getuid !== "function" || process.getuid() !== 0) {
    const eaccesRoot = join(structRoot, ".."); // real dir parent
    void eaccesRoot;
    const privRoot = join(base, ".zcode", "projects", "fedcba9876543210", "jdb-tmp");
    mkdirSync(privRoot, { recursive: true });
    const privChild = join(privRoot, "private-session-123");
    mkdirSync(privChild);
    writeFileSync(join(privChild, "inside.txt"), "still-here");
    chmodSync(privRoot, 0o000);
    try {
      assert.equal(cleanupJdbSessionTempDir(privChild, privRoot), false, "EACCES lstat 失败必须返回 false");
    } finally {
      chmodSync(privRoot, 0o755);
    }
    assert.equal(readFileSync(join(privChild, "inside.txt"), "utf8"), "still-here", "EACCES 拒绝清理后目录内容不得被动过");
  }
});
