import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { depsRoot } from "../engine/project-deps.mjs";
import { jdbDependencyRoots } from "../engine/jdb/runtimes.mjs";
import { createJdbServer } from "../engine/jdb/server.mjs";
import { makeTempDir } from "./lib/debug-test-env.mjs";
import { resolveWorkspaceFile, resolveClassPathEntries, mainClassFile } from "../engine/debug-target.mjs";

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "zcode-debug-target-")));
  const workspace = join(base, "workspace");
  const deps = join(base, "deps");
  mkdirSync(workspace);
  mkdirSync(deps);
  writeFileSync(join(workspace, "demo.py"), "x=1\n");
  mkdirSync(join(workspace, "classes", "pkg"), { recursive: true });
  writeFileSync(join(workspace, "classes", "Demo.class"), Buffer.from("class"));
  writeFileSync(join(workspace, "classes", "pkg", "Main.class"), Buffer.from("class"));
  writeFileSync(join(deps, "dep.jar"), Buffer.from("jar"));
  return { base, workspace, deps };
}

test("工作区文件接受真实路径并拒绝越界、相对路径与 ..", () => {
  const { base, workspace } = fixture();
  const target = join(workspace, "demo.py");
  assert.equal(resolveWorkspaceFile(workspace, target, ".py"), target);
  assert.throws(() => resolveWorkspaceFile(workspace, join(base, "demo.py"), ".py"), /工作区|绝对路径/);
  assert.throws(() => resolveWorkspaceFile(workspace, `${workspace}/../workspace/demo.py`, ".py"), /不能包含|\.\.|工作区/);
  assert.throws(() => resolveWorkspaceFile(workspace, "demo.py", ".py"), /绝对路径/);
  assert.throws(() => resolveWorkspaceFile(workspace, join(workspace, "missing.py"), ".py"), /不存在|ENOENT/);
  assert.throws(() => resolveWorkspaceFile(workspace, target, ".java"), /后缀|\.py/);
});

test("软链目标文件与软链中间目录都拒绝", () => {
  const { workspace } = fixture();
  const target = join(workspace, "demo.py");
  symlinkSync(target, join(workspace, "link.py"));
  assert.throws(() => resolveWorkspaceFile(workspace, join(workspace, "link.py"), ".py"), /符号链接|软链|真实路径/);
  mkdirSync(join(workspace, "realdir"));
  writeFileSync(join(workspace, "realdir", "a.py"), "x=1\n");
  symlinkSync(join(workspace, "realdir"), join(workspace, "linkdir"));
  assert.throws(() => resolveWorkspaceFile(workspace, join(workspace, "linkdir", "a.py"), ".py"), /符号链接|软链/);
});

test("classpath 允许工作区和当前项目依赖，拒绝越界与指向有效目录的软链条目本身", () => {
  const { base, workspace, deps } = fixture();
  const entries = resolveClassPathEntries(workspace, [join(workspace, "classes"), join(deps, "dep.jar")], [deps]);
  assert.equal(entries.length, 2);
  assert.equal(mainClassFile(entries, "Demo"), join(workspace, "classes", "Demo.class"));

  const outside = join(base, "outside.jar");
  writeFileSync(outside, "jar");
  assert.throws(() => resolveClassPathEntries(workspace, [outside], [deps]), /越过|classpath/);

  // 回归：旧实现 lstat(realpath(entry)) 永远查不出软链——即使软链指向允许范围内的真目录也必须拒。
  symlinkSync(join(workspace, "classes"), join(workspace, "classes-link"));
  assert.throws(() => resolveClassPathEntries(workspace, [join(workspace, "classes-link")], [deps]), /符号链接|软链/);
  symlinkSync(join(deps, "dep.jar"), join(deps, "dep-link.jar"));
  assert.throws(() => resolveClassPathEntries(workspace, [join(deps, "dep-link.jar")], [deps]), /符号链接|软链/);
});

test("classpath 中间软链目录、逃逸链接、相对路径和非 jar 文件被拒", () => {
  const { base, workspace, deps } = fixture();
  symlinkSync(join(workspace, "classes"), join(deps, "sub"));
  assert.throws(() => resolveClassPathEntries(workspace, [join(deps, "sub")], [deps]), /符号链接|软链/);
  assert.throws(() => resolveClassPathEntries(workspace, ["relative/classes"], [deps]), /绝对路径/);
  assert.throws(() => resolveClassPathEntries(workspace, [join(workspace, "demo.py")], [deps]), /目录|jar/);
  assert.deepEqual(resolveClassPathEntries(workspace, [join(workspace, "classes")], [join(deps, "missing-root")]), [join(workspace, "classes")], "不存在的可选依赖根跳过，但工作区条目仍可用");
  assert.throws(() => resolveClassPathEntries(workspace, [join(deps, "dep.jar")], [join(deps, "missing-root")]), /越过|classpath/);
  assert.throws(() => resolveClassPathEntries(workspace, [join(base, "nope-dir")], [deps]), /不存在|classpath/);
});

test("主类必须恰好有一个真实目录 .class；软链 class 与软链包目录被拒；jar 内不算", () => {
  const { workspace, deps } = fixture();
  assert.throws(() => mainClassFile([join(workspace, "classes")], "missing.Main"), /恰好有一个/);
  const second = join(workspace, "second");
  mkdirSync(second);
  writeFileSync(join(second, "Demo.class"), Buffer.from("class"));
  assert.throws(() => mainClassFile([join(workspace, "classes"), second], "Demo"), /恰好有一个/);
  assert.throws(() => mainClassFile([deps], "dep"), /恰好有一个|主类/);

  symlinkSync(join(workspace, "classes", "Demo.class"), join(workspace, "classes", "Linked.class"));
  assert.throws(() => mainClassFile([join(workspace, "classes")], "Linked"), /符号链接/);

  mkdirSync(join(workspace, "classes", "realpkg"));
  writeFileSync(join(workspace, "classes", "realpkg", "Main.class"), Buffer.from("class"));
  symlinkSync(join(workspace, "classes", "realpkg"), join(workspace, "classes", "pkglink"));
  assert.throws(() => mainClassFile([join(workspace, "classes")], "pkglink.Main"), /符号链接/);
});


test("JDB classpath 依赖根收窄：jdb-tmp / python-debug-* 即使含真实 .class 也拒绝，正常 deps/gradle-home jar 与外部明确目录通过", async () => {
  const base = makeTempDir("zc-jdb-cp-iso-");
  const appDir = join(base, "app");
  const workspace = join(base, "ws");
  mkdirSync(join(appDir, "files", "home"), { recursive: true });
  mkdirSync(join(workspace, "classes"), { recursive: true });

  // 主类真实 class 头（major 61 同时满足 project<=61 与 external<=65）
  const hdr = Buffer.alloc(10);
  hdr.writeUInt32BE(0xcafebabe, 0);
  hdr.writeUInt16BE(61, 6);
  writeFileSync(join(workspace, "classes", "Main.class"), hdr);

  const depOpts = { home: join(appDir, "files", "home"), cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } };
  const deps = depsRoot(depOpts);
  const bucket = dirname(deps);

  const validDepsJar = join(deps, "demo-pkg", "lib", "dep.jar");
  const validGradleJar = join(bucket, "gradle-home", "caches", "modules-2", "files-2.1", "good.jar");
  const extGradleJar = join(bucket, "jdk-cache", "gradle-home", "caches", "ext-good.jar");
  const extMavenJar = join(bucket, "jdk-cache", "maven-repository", "org", "ext", "mvn-good.jar");
  for (const p of [validDepsJar, validGradleJar, extGradleJar, extMavenJar]) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, Buffer.from("PK-jar-sentinel"));
  }

  // 临时目录里放真实的 .class 文件（带合法 CAFEBABE 头）
  const tempDirs = [
    join(bucket, "jdb-tmp", "some-session-launch-1", "classes"),
    join(bucket, "python-debug-libs", "classes"),
    join(bucket, "python-debug-tmp", "x", "classes"),
    join(bucket, "python-debug-worker", "classes"),
    join(bucket, "jdk-cache", "tmp-classes"), // 外置 jdk-cache 下非明确目录也不允许
  ];
  for (const d of tempDirs) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "Main.class"), hdr);
  }

  const projRoots = jdbDependencyRoots({ appDir, workspace, runtime: "project" });
  assert.deepEqual([...projRoots].sort(), [deps, join(bucket, "gradle-home")].sort(), "project 依赖根只能是 deps 根与 gradle-home");
  const extRoots = jdbDependencyRoots({ appDir, workspace, runtime: "external" });
  assert.deepEqual([...extRoots].sort(), [join(bucket, "jdk-cache", "gradle-home"), join(bucket, "jdk-cache", "maven-repository")].sort(),
    "external 依赖根只能是 jdk-cache 下 gradle-home 与 maven-repository");

  // 纯 resolveClassPathEntries 层：临时目录全部拒（即使含真实 .class）；正常 jar 全部通过
  for (const d of tempDirs) {
    assert.throws(() => resolveClassPathEntries(workspace, [d], projRoots), /允许的依赖根|越过|允许根/);
    assert.throws(() => resolveClassPathEntries(workspace, [d], extRoots), /允许的依赖根|越过|允许根/);
  }
  assert.deepEqual(resolveClassPathEntries(workspace, [validDepsJar, validGradleJar], projRoots), [validDepsJar, validGradleJar]);
  assert.deepEqual(resolveClassPathEntries(workspace, [extGradleJar, extMavenJar], extRoots), [extGradleJar, extMavenJar]);

  // createJdbServer jdb_start 端到端预检层：临时目录中的真 .class 被拒且适配器零调用；正常 jar + 工作区主类通过
  for (const [runtime, roots, goodJars] of [
    ["project", projRoots, [validDepsJar, validGradleJar]],
    ["external", extRoots, [extGradleJar, extMavenJar]],
  ]) {
    for (const d of tempDirs) {
      let adapterCalls = 0;
      const server = createJdbServer({
        workspace,
        availability: { [runtime]: { installed: true, enabled: true, version: runtime === "project" ? "17" : "21" } },
        dependencyRoots: (rt) => jdbDependencyRoots({ appDir, workspace, runtime: rt }),
        adapters: {
          [runtime]: async () => { adapterCalls += 1; throw new Error("must not spawn for temp classpath dir"); },
        },
      });
      try {
        const out = await server.callTool("jdb_start", { runtime, mainClass: "Main", classPath: [d] });
        assert.equal(out.isError, true, `${runtime} 临时目录 ${d} 必须拒绝：${out.text}`);
        assert.match(out.text, /依赖根|越过|允许根/);
        assert.equal(adapterCalls, 0, "临时目录被拒必须在 spawn 适配器之前拦截");
        assert.equal(server.hasSession(), false);
      } finally {
        await server.close();
      }
    }

    // 正常 jar 通过：适配器会被调用，server 进入 ready
    let goodCalls = 0;
    const fakeInst = {
      events: [],
      async call(action) { return action === "state" ? { state: "ready" } : { ok: true }; },
      async readOutput() { return { stdout: "", stderr: "" }; },
      async close() {},
    };
    const okServer = createJdbServer({
      workspace,
      availability: { [runtime]: { installed: true, enabled: true, version: runtime === "project" ? "17" : "21" } },
      dependencyRoots: (rt) => jdbDependencyRoots({ appDir, workspace, runtime: rt }),
      adapters: { [runtime]: async () => { goodCalls += 1; return fakeInst; } },
    });
    try {
      const okOut = await okServer.callTool("jdb_start", { runtime, mainClass: "Main", classPath: [join(workspace, "classes"), ...goodJars] });
      assert.equal(okOut.isError, false, `正常 ${runtime} 依赖 jar 必须通过：${okOut.text}`);
      assert.equal(goodCalls, 1, "正常 classpath 应恰好创建一次调试会话适配器");
      assert.equal(okServer.hasSession(), true);
    } finally {
      await okServer.close();
    }
  }
});
