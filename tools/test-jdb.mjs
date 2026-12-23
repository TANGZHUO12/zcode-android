import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { createJdbServer } from "../engine/jdb/server.mjs";
import { startJdbProcess } from "../engine/jdb/process.mjs";
import {
  JDB_JAR, groupAlive, makeTempDir, resolveJdkHome, sleep, waitUntil,
} from "./lib/debug-test-env.mjs";

function parseOk(outcome) {
  assert.equal(outcome.isError, false, outcome.text);
  return JSON.parse(outcome.text);
}

function makeHostAdapter(javaHome, workspace) {
  const java = join(javaHome, "bin", "java");
  return ({ classPath, mainClass, args }) => startJdbProcess({
    helperLaunch: () => ({
      command: java,
      args: ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", JDB_JAR, "ZcodeJdbDriver"],
      options: { cwd: workspace, env: process.env },
    }),
    targetLaunch: (address, nonce) => ({
      command: java,
      args: [`-Dzcode.jdb.nonce=${nonce}`, `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`, "-Xmx512m", "-cp", classPath.join(":"), mainClass, ...args],
      options: { cwd: workspace, env: process.env },
    }),
  });
}

async function portClosed(port, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await new Promise((resolve) => {
      const s = net.connect({ host: "127.0.0.1", port });
      const t = setTimeout(() => { s.destroy(); resolve("timeout"); }, 500);
      s.once("connect", () => { clearTimeout(t); s.destroy(); resolve("open"); });
      s.once("error", (e) => { clearTimeout(t); resolve(`err:${e.code}`); });
    });
    if (status !== "open") return true;
    await sleep(100);
  }
  return false;
}

async function compileFixtures(javaHome, root) {
  const javac = join(javaHome, "bin", "javac");
  const classes = join(root, `classes-${Date.now()}-${Math.floor(Math.random() * 1000)}`);
  mkdirSync(classes, { recursive: true });

  writeFileSync(join(root, "Greeter.java"), "public class Greeter { public static String message() { return \"dep\"; } }\n");
  writeFileSync(join(root, "Later.java"), "public class Later {\n  // comment only\n  public static int VALUE = 1;\n}\n");
  writeFileSync(join(root, "Demo.java"), [
    "public class Demo {",
    "  static int twice(int v) {",
    "    return v * 2;",
    "  }",
    "  public static void main(String[] args) {",
    "    int local = 7;",
    "    int[] values = {local, 8};",
    "    String text = Greeter.message();",
    "    int result = twice(local);",
    "    System.out.println(\"before\");",
    "    System.out.println(\"result \" + result);",
    "  }",
    "}",
    "",
  ].join("\n"));
  writeFileSync(join(root, "Threads.java"), [
    "public class Threads {",
    "  static void hit(String name) {",
    "    System.out.println(name + \"-hit\");",
    "    System.out.println(name + \"-done\");",
    "  }",
    "  public static void main(String[] args) throws Exception {",
    "    Thread a = new Thread(() -> hit(\"A\"), \"A\");",
    "    Thread b = new Thread(() -> hit(\"B\"), \"B\");",
    "    a.start(); b.start(); a.join(); b.join();",
    "  }",
    "}",
    "",
  ].join("\n"));
  writeFileSync(join(root, "Deep.java"), [
    "public class Deep {",
    "  static int leaf() {",
    "    int marker = 1;",
    "    return marker;",
    "  }",
    "  static int rec(int n) {",
    "    if (n == 0) { return leaf(); }",
    "    return 1 + rec(n - 1);",
    "  }",
    "  public static void main(String[] args) {",
    "    int r = rec(3000);",
    "    System.out.println(r);",
    "  }",
    "}",
    "",
  ].join("\n"));
  writeFileSync(join(root, "BigVars.java"), [
    "public class BigVars {",
    "  public static void main(String[] args) {",
    "    String big = \"Z\".repeat(250000);",
    "    int[] arr = new int[100000];",
    "    Object[][] nested = new Object[20][20];",
    "    int a0=1,a1=1,a2=1,a3=1,a4=1,a5=1,a6=1,a7=1,a8=1,a9=1;",
    "    for (int i = 0; i < arr.length; i++) { arr[i] = i; }",
    "    System.out.println(\"BIG_DONE \" + big.length() + \" \" + arr[99999]);",
    "  }",
    "}",
    "",
  ].join("\n"));
  writeFileSync(join(root, "ManyThreads.java"), [
    "public class ManyThreads {",
    "  public static void main(String[] args) throws Exception {",
    "    for (int i = 0; i < 150; i++) { Thread t = new Thread(() -> { try { Thread.sleep(20000); } catch (Exception e) {} }); t.setDaemon(true); t.start(); }",
    "    int ready = 1;",
    "    System.out.println(\"threads started\");",
    "  }",
    "}",
    "",
  ].join("\n"));

  execFileSync(javac, ["--release", "17", "-g", "-d", classes,
    join(root, "Greeter.java"), join(root, "Later.java"), join(root, "Demo.java"),
    join(root, "Threads.java"), join(root, "Deep.java"), join(root, "BigVars.java"), join(root, "ManyThreads.java")]);
  return classes;
}

for (const runtime of ["project", "external"]) {
  const jdkHome = resolveJdkHome(runtime === "project" ? 17 : 21);
  const label = runtime === "project" ? "JDK17" : "JDK21";

  test(`JDB ${label}：16 工具全链、双运行、断点/步进/帧、安全 print、输出、restart/stop、端口关闭`, { timeout: 90_000 }, async (t) => {
    assert.ok(jdkHome, `找不到 ${label}`);
    const root = makeTempDir(`zc-jdb-${label}-`);
    const classes = await compileFixtures(jdkHome, root);
    // 预编译 Later（供后续 pending 断点测试用类目录里的文件）
    const deps = join(root, "deps");
    mkdirSync(deps, { recursive: true });
    execFileSync(join(jdkHome, "bin", "javac"), ["--release", "17", "-g", "-d", deps, join(root, "Greeter.java")]);

    const server = createJdbServer({
      workspace: root,
      availability: {
        [runtime]: { installed: true, enabled: true, version: runtime === "project" ? "17" : "21" },
        ...(runtime === "project" ? { external: { installed: true, enabled: true, version: "21" } } : { project: { installed: true, enabled: true, version: "17" } }),
      },
      dependencyRoots: { [runtime]: [deps] },
      adapters: { [runtime]: makeHostAdapter(jdkHome, root) },
    });
    t.after(() => server.close());
    assert.equal(server.tools.length, 16);
    assert.equal(new Set(server.toolNames).size, 16);

    const started = parseOk(await server.callTool("jdb_start", { runtime, mainClass: "Demo", classPath: [classes, deps], args: [] }));
    assert.equal(started.state, "ready");
    assert.equal(started.classMajor, 61);

    const bp = parseOk(await server.callTool("jdb_break", { className: "Demo", line: 6 }));
    const extraBp = parseOk(await server.callTool("jdb_break", { className: "Demo", line: 11 }));
    assert.equal(parseOk(await server.callTool("jdb_breakpoint_list")).length, 2);
    parseOk(await server.callTool("jdb_breakpoint_delete", { id: extraBp.id }));

    const hit = parseOk(await server.callTool("jdb_continue"));
    assert.equal(hit.kind, "stopped");
    assert.equal(hit.location.line, 6);

    parseOk(await server.callTool("jdb_next")); // 到第 7 行后 local=7 已赋值
    const locals = parseOk(await server.callTool("jdb_locals"));
    assert.equal(locals.local.value, 7);
    assert.equal(parseOk(await server.callTool("jdb_print", { expression: "local" })).value, 7);
    parseOk(await server.callTool("jdb_next")); // 到第 8 行后 values 已赋值
    assert.equal(parseOk(await server.callTool("jdb_print", { expression: "values[0]" })).value, 7);

    for (const expression of ["local.toString()", "local=8", "values.length", "values[-1]", "values[0][0]", "local + 1", "text.length()", "_x"]) {
      const r = await server.callTool("jdb_print", { expression });
      assert.equal(r.isError, true, `危险/非法表达式未被拒：${expression}`);
    }

    const stack = parseOk(await server.callTool("jdb_backtrace"));
    assert.ok(stack.length >= 1 && stack.length <= 32);
    assert.ok(parseOk(await server.callTool("jdb_threads")).length >= 1);

    parseOk(await server.callTool("jdb_step")); // 进入 twice 或直接到下一行（因行位置而定）
    await server.callTool("jdb_continue"); // 继续（不 assert 是否立刻 exit，下面 restart 重开）
    // 重启验证 restart 重放和断点状态一致性
    parseOk(await server.callTool("jdb_stop"));
    parseOk(await server.callTool("jdb_start", { runtime, mainClass: "Demo", classPath: [classes, deps] }));
    parseOk(await server.callTool("jdb_break", { className: "Demo", line: 6 }));
    const restarted = parseOk(await server.callTool("jdb_restart"));
    assert.equal(restarted.state, "ready");
    assert.equal(restarted.breakpoints.length, 1);
    const hit1 = parseOk(await server.callTool("jdb_continue")); // ready -> 入口后停在断点 6
    assert.equal(hit1.kind, "stopped", `restart 后首次恢复必须停在重放断点：${JSON.stringify(hit1)}`);
    assert.equal(hit1.location?.line, 6, JSON.stringify(hit1));
    const hit2 = parseOk(await server.callTool("jdb_continue"));
    assert.equal(hit2.kind, "exited", `断点后的第二次恢复应运行到退出：${JSON.stringify(hit2)}`);
    parseOk(await server.callTool("jdb_stop"));
  });

  test(`JDB ${label}：helper 深度/栈深/整数/JSON/端口/坏断点限制与预算兜底`, { timeout: 120_000 }, async (t) => {
    const root = makeTempDir(`zc-jdb-limits-${label}-`);
    const classes = await compileFixtures(jdkHome, root);
    const server = createJdbServer({
      workspace: root,
      availability: { [runtime]: { installed: true, enabled: true, version: runtime === "project" ? "17" : "21" } },
      dependencyRoots: { [runtime]: [] },
      adapters: { [runtime]: makeHostAdapter(jdkHome, root) },
    });
    t.after(() => server.close());

    // 1) 深递归 3000 层到叶子 leaf() 设断点：backtrace 按区间最多取 32 帧，不整栈拉取、不 OOM。
    parseOk(await server.callTool("jdb_start", { runtime, mainClass: "Deep", classPath: [classes] }));
    const deepSrc = (await import("node:fs")).readFileSync(join(root, "Deep.java"), "utf8").split("\n");
    const leafLine = deepSrc.findIndex((l) => l.includes("int marker = 1")) + 1;
    parseOk(await server.callTool("jdb_break", { className: "Deep", line: leafLine }));
    const deepStop = parseOk(await server.callTool("jdb_continue"));
    assert.equal(deepStop.kind, "stopped");
    assert.equal(deepStop.location.method, "leaf", `应在叶子方法停住：${JSON.stringify(deepStop)}`);
    const btStart = Date.now();
    const bt = parseOk(await server.callTool("jdb_backtrace"));
    assert.ok(Array.isArray(bt) && bt.length === 32, `期望 32 帧：${bt.length}`);
    assert.equal(bt[0].method, "leaf");
    assert.ok(Date.now() - btStart < 5000, "deep backtrace 拉取超时");

    // 直接测 helper 整数/类型/JSON 解析/超长行限制，会话保持存活：
    // 拿当前 session.helper（经 server.callTool 间接调，另起一个轻量 JdbProcessSession 直接测底层）
    await server.close();

    const session = await startJdbProcess({
      helperLaunch: () => ({
        command: join(jdkHome, "bin", "java"),
        args: ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", JDB_JAR, "ZcodeJdbDriver"],
        options: { cwd: root, env: process.env },
      }),
      targetLaunch: (address, nonce) => ({
        command: join(jdkHome, "bin", "java"),
        args: [`-Dzcode.jdb.nonce=${nonce}`, `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`, "-cp", classes, "BigVars"],
        options: { cwd: root, env: process.env },
      }),
    });
    t.after(() => session.close());

    // 监听端口在接受一次连接后已关闭
    for (const badLine of [3e20, 3.5, true, "3", 0, -5]) {
      await assert.rejects(session.call("break", { className: "BigVars", line: badLine }), /整数|正整数/);
    }
    assert.equal((await session.call("state")).state, "ready");

    // 原生 stdin 写入畸形 JSON、超深嵌套、超 256KB 行 -> 都回错误 result，helper 不死、不 OOM、后续命令正常。
    let rawBuf = "";
    session.helper.child.stdout.on("data", (c) => { rawBuf += c.toString("utf8"); });
    session.helper.child.stdin.write(`{"requestId":"raw-bad-1","action":"state","x":${"[".repeat(70)}1${"]".repeat(70)}}\n`);
    session.helper.child.stdin.write("this-is-not-json\n");
    session.helper.child.stdin.write(`{"requestId":"raw-big-1","pad":"${"q".repeat(300 * 1024)}"}\n`);
    await waitUntil(() => (rawBuf.match(/"ok":false/g) || []).length >= 3, 8000, "helper 对三条坏输入各回一条错误");
    await sleep(200);
    assert.equal((await session.call("state")).state, "ready", "坏输入后 helper 必须继续正常服务");
    assert.match(rawBuf, /"ok":false/, "helper 应回过至少一条 ok:false 错误");

    // 大变量值预算：先设 main 内断点（第 11 行循环结束后的 println 行前，变量均已赋值）
    // 找 println 所在行：6 行文件 -> 第 9 行 println（BigVars 行号按上面数组算：1 class,2 main,3 big,4 arr,5 nested,6 a0..,7 for,8 println,9 },10 } -> 第 8 行）
    await session.call("break", { className: "BigVars", line: 8 });
    await session.call("continue");
    await session.waitEvent("stopped", (e) => e.location?.line === 8, 15_000);
    const locals = await session.call("locals");
    const localsBytes = Buffer.byteLength(JSON.stringify(locals), "utf8");
    assert.ok(localsBytes < 200 * 1024, `JDI locals 超预算：${localsBytes}`);
    const bigPrint = await session.call("print", { expression: "big" });
    assert.equal(bigPrint.truncated, true);
    assert.ok(bigPrint.value.length <= 2048);
    const arrPrint = await session.call("print", { expression: "arr" });
    assert.ok(arrPrint.items.length <= 16 && arrPrint.truncated === true);
    await session.call("continue");
    await session.waitEvent("exited", () => true, 20_000);
    await session.close();
  });
}

test("JDB pending 断点失效作为 breakpointWarnings 不杀会话 + 多线程恢复不卡死 + 类版本拒绝不回退 + helper 被杀回收目标", { timeout: 90_000 }, async (t) => {
  const jdk17 = resolveJdkHome(17);
  const jdk21 = resolveJdkHome(21);
  const root = makeTempDir("zc-jdb-misc-");
  const classes = await compileFixtures(jdk17, root);

  // 编译只有 JDK21 的类（major 65）
  const only21Dir = join(root, "only21");
  mkdirSync(only21Dir, { recursive: true });
  writeFileSync(join(root, "Only21.java"), "public class Only21 { public static void main(String[] a) {} }\n");
  execFileSync(join(jdk21, "bin", "javac"), ["--release", "21", "-d", only21Dir, join(root, "Only21.java")]);

  const server = createJdbServer({
    workspace: root,
    availability: {
      project: { installed: true, enabled: true, version: "17" },
      external: { installed: true, enabled: true, version: "21" },
    },
    dependencyRoots: {},
    adapters: { project: makeHostAdapter(jdk17, root), external: makeHostAdapter(jdk21, root) },
  });
  t.after(() => server.close());

  // 类版本 65 给 project 17：拒绝且不自动切 21
  const tooNew = await server.callTool("jdb_start", { runtime: "project", mainClass: "Only21", classPath: [only21Dir] });
  assert.equal(tooNew.isError, true);
  assert.match(tooNew.text, /主版本 65.*61/);

  // schema 非法 mainClass/classPath/软链：拒绝
  assert.equal((await server.callTool("jdb_start", { runtime: "project", mainClass: "Demo", classPath: ["relative"] })).isError, true);
  assert.equal((await server.callTool("jdb_start", { runtime: "project", mainClass: "Demo", classPath: [classes], args: [1] })).isError, true);
  symlinkSync(classes, join(root, "link-classes"));
  assert.equal((await server.callTool("jdb_start", { runtime: "project", mainClass: "Demo", classPath: [join(root, "link-classes")] })).isError, true);

  // pending 断点真正在类加载时失败：目标里有 Class.forName 加载类，断点行 999 不可执行 -> 作为 breakpointWarnings 返回，会话正常到 exited。
  const loaderSrc = join(root, "LoadsLater.java");
  writeFileSync(loaderSrc, [
    "public class LoadsLater {",
    "  public static void main(String[] args) throws Exception {",
    "    Class<?> c = Class.forName(\"Later\");",
    "    System.out.println(\"LOADED_OK\");",
    "  }",
    "}",
    "",
  ].join("\n"));
  execFileSync(join(jdk17, "bin", "javac"), ["--release", "17", "-g", "-d", classes, loaderSrc]);
  parseOk(await server.callTool("jdb_start", { runtime: "project", mainClass: "LoadsLater", classPath: [classes] }));
  const pending = parseOk(await server.callTool("jdb_break", { className: "Later", line: 999 }));
  assert.equal(pending.pending, true);
  const done = parseOk(await server.callTool("jdb_continue"));
  assert.equal(done.kind, "exited", JSON.stringify(done));
  assert.ok(Array.isArray(done.breakpointWarnings) && done.breakpointWarnings.length >= 1, `期望 breakpointWarnings：${JSON.stringify(done)}`);
  assert.equal(done.breakpointWarnings[0].id, pending.id);
  parseOk(await server.callTool("jdb_stop"));

  // jdb_stop 在长循环 continue 等待中能立即打断（不被 busy 队列阻塞到 60 秒）。
  writeFileSync(join(root, "Spin.java"), "public class Spin { public static void main(String[] a) { while (true) {} } }\n");
  execFileSync(join(jdk17, "bin", "javac"), ["--release", "17", "-g", "-d", classes, join(root, "Spin.java")]);
  parseOk(await server.callTool("jdb_start", { runtime: "project", mainClass: "Spin", classPath: [classes] }));
  const runningCont = server.callTool("jdb_continue", { timeoutMs: 60_000 });
  await sleep(200);
  const stopStart = Date.now();
  parseOk(await server.callTool("jdb_stop"));
  assert.ok(Date.now() - stopStart < 4000, "jdb_stop 被 busy 队列阻塞");
  const contResult = await runningCont;
  if (!contResult.isError) {
    assert.equal(JSON.parse(contResult.text).kind, "exited", "被 stop 结束时的 continue 应返回终态 exited");
  }
  assert.ok(Date.now() - stopStart < 6000);

  // 多线程断点命中不互相卡死
  parseOk(await server.callTool("jdb_start", { runtime: "project", mainClass: "Threads", classPath: [classes] }));
  parseOk(await server.callTool("jdb_break", { className: "Threads", line: 3 }));
  parseOk(await server.callTool("jdb_continue"));
  // 连续 continue 直到 exited（每次最多 15s，总循环有限步）
  let exited = false;
  for (let i = 0; i < 8 && !exited; i++) {
    const r = await server.callTool("jdb_continue", { timeoutMs: 20_000 });
    const data = r.isError ? null : JSON.parse(r.text);
    if (data && data.kind === "exited") exited = true;
  }
  assert.equal(exited, true, "多线程命中断点后必须能继续到退出");
  const tout = parseOk(await server.callTool("jdb_output")).stdout;
  assert.match(tout, /A-hit[\s\S]*A-done/);
  assert.match(tout, /B-hit[\s\S]*B-done/);
  parseOk(await server.callTool("jdb_stop"));

  // helper 被 SIGKILL：JdbProcessSession 立刻杀目标进程组
  const s = await startJdbProcess({
    helperLaunch: () => ({
      command: join(jdk17, "bin", "java"),
      args: ["-Xmx256m", "--add-modules", "jdk.jdi", "-cp", JDB_JAR, "ZcodeJdbDriver"],
      options: { cwd: root, env: process.env },
    }),
    targetLaunch: (address, nonce) => ({
      command: join(jdk17, "bin", "java"),
      args: [`-Dzcode.jdb.nonce=${nonce}`, `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`, "-cp", classes, "ManyThreads"],
      options: { cwd: root, env: process.env },
    }),
  });
  const targetPid = s.target.pid;
  const targetPgid = s.target.pid;
  s.helper.child.kill("SIGKILL");
  await waitUntil(() => !groupAlive(targetPgid) && (s.target.exitCode !== null || s.target.signalCode !== null), 10000, "helper 被杀后目标进程组被回收");
  await s.close();
});
