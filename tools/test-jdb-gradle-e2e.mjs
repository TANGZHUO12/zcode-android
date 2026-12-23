import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createJdbServer } from "../engine/jdb/server.mjs";
import { jdbAvailability, jdbDependencyRoots, startProjectJdb } from "../engine/jdb/runtimes.mjs";
import { prepareJavaTools } from "../engine/java-tools.mjs";
import { prepareProjectTools } from "../engine/project-tools.mjs";
import { depById, depDir, ensureDep, isInstalled } from "../engine/project-deps.mjs";
import {
  ENGINE_DIR, makeTempDir, resolveJdkHome, writeProjectGuardFixture,
} from "./lib/debug-test-env.mjs";

// 纯 Java 工程 Gradle → 项目 gradle-home Maven 缓存 → JDB 真实主链（不用 javac 直接编工程冒充 Gradle）：
// 1. 真实 prepareProjectTools / prepareJavaTools 生成 ~/.zcode/project-tools.sh 与 java-tools.sh（含 gradle()、zc_dep_ensure、zc_java_links、zc_gradle_mirrors）。
// 2. android-sdk 走真实 ensureDep（sdk-skeleton 离线拼骨架、核对随仓库 prebuilts sha256），并在 gradle() 内由真实 zc_dep_ensure → zc_dep_node
//    调 node engine/project-deps.mjs ensure android-sdk 复核链接（不桩 zc_dep_node）。
// 3. Gradle 发行包 / JDK 本机来源显式区分：
//    - 若本机有与 DEPS 清单 sha256 一致的 gradle-9.9.3-bin.zip，优先真实 ensureDep({ id:"gradle", source: zip }) 装进项目 deps/gradle；
//    - 若没有离线清单 zip、本机只有已缓存（已解压）Gradle 发行目录，明确标记 chainMode=host-cached-gradle-in-project-shell-function，
//      用真实 gradle() shell 函数（其 zc_dep_ensure gradle 快路只认项目 deps/gradle/.zcode-dep.json，写入真实版本号的诚实 marker）
//      经项目 <appDir>/files/bin/java → 测试 nativeDir/libzcjava.so → 本机 macOS JDK17 二进制跑 org.gradle.launcher.GradleMain。
//      Android Termux JDK 是 bionic ELF 无法在 macOS 执行，故项目 deps/jdk 是隔离的 host JDK17 布局映射（libinstrument/libjdwp 拷自真 .dylib，
//      marker 按 test-jdb-guard.mjs 同约定写 DEPS jdk 身份）；libzcjava.so 只是 Mac 上的 exec 转发脚本（与 debug-test-env.mjs 同类边界替身，
//      并逐次记录 argv/env 供核对），JDI helper（jdb.jar ZcodeJdbDriver）、JDWP、nonce 门岗、server/process 全为生产代码。
// 4. Maven 依赖：从本机 ~/.gradle 缓存取真实已发布 commons-io jar + POM 及父 POM 链（核对 jar SHA-1 == 缓存目录名），用测试内 127.0.0.1
//    回环 HTTP 仓库供 Gradle 真实走 HTTP 解析下载进「项目 gradle-home/caches/modules-2/files-2.1」（不碰外网/云/设备，保证 jar 落在项目缓存内）。
//    第一次 gradle classes 在线（仅回环）下载；第二次 gradle build -x test --offline 强制只用项目缓存，验证缓存命中。
// 5. JDB 用 debug-broker.mjs 同款 availability=jdbAvailability、dependencyRoots=jdbDependencyRoots、createJdbServer，
//    适配器直接调用生产 startProjectJdb（仅计数记录入参，不改其行为），跑 break/continue/locals/continue/output/stop，
//    并验证工作区/项目允许根之外的临时目录与全局 ~/.gradle jar 作 classpath 仍被拒且不触发 startProjectJdb。

const GROUP_ID = "commons-io";
const ARTIFACT_ID = "commons-io";
const PREFERRED_VERSION = "2.16.1";

function sha1Hex(buf) {
  return createHash("sha1").update(buf).digest("hex");
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function parseOk(outcome) {
  assert.equal(outcome.isError, false, outcome.text);
  return JSON.parse(outcome.text);
}

function tagText(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`));
  return m ? m[1].trim() : null;
}

function walkRegularJars(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walkRegularJars(p, out);
    else if (entry.isFile() && entry.name.endsWith(".jar")) out.push(p);
  }
  return out;
}

function assertNoSymlinkChain(root, target) {
  const rel = relative(root, target);
  assert.ok(rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)), `${target} 必须位于 ${root} 内`);
  let cur = root;
  for (const part of rel ? rel.split(sep) : []) {
    cur = join(cur, part);
    assert.equal(lstatSync(cur).isSymbolicLink(), false, `classpath 链上不允许软链：${cur}`);
  }
}

function findHostMavenArtifact(g, a, preferredVersion = null) {
  const homeGradleFiles = join(homedir(), ".gradle", "caches", "modules-2", "files-2.1");
  const baseDir = join(homeGradleFiles, g, a);
  assert.ok(existsSync(baseDir), `本机 Gradle 缓存缺少 Maven 构件目录：${baseDir}（离线 Maven 依赖缺失，测试明确失败，不伪造通过）`);
  const versions = readdirSync(baseDir).filter((name) => existsSync(join(baseDir, name)));
  assert.ok(versions.length > 0, `本机 Gradle 缓存中 ${g}:${a} 没有任何已缓存版本`);
  const ordered = preferredVersion && versions.includes(preferredVersion)
    ? [preferredVersion, ...versions.filter((v) => v !== preferredVersion).sort().reverse()]
    : versions.sort().reverse();
  for (const v of ordered) {
    const vDir = join(baseDir, v);
    const pom = findHostPom(g, a, v);
    if (!pom) continue;
    for (const hashDir of readdirSync(vDir)) {
      const dir = join(vDir, hashDir);
      if (!statSync(dir).isDirectory()) continue;
      const jar = join(dir, `${a}-${v}.jar`);
      if (existsSync(jar) && !lstatSync(jar).isSymbolicLink()) {
        return { groupId: g, artifactId: a, version: v, jar, pom, hashDir };
      }
    }
  }
  assert.fail(`本机 Gradle 缓存 ${g}:${a} 下找不到成对的 .jar/.pom`);
}

function findHostPom(g, a, v) {
  const vDir = join(homedir(), ".gradle", "caches", "modules-2", "files-2.1", g, a, v);
  if (!existsSync(vDir)) return null;
  for (const hashDir of readdirSync(vDir)) {
    const pom = join(vDir, hashDir, `${a}-${v}.pom`);
    if (existsSync(pom) && statSync(pom).isFile()) return pom;
  }
  return null;
}

function findCachedGradleDistribution(preferredVersion = null) {
  const distsRoot = join(homedir(), ".gradle", "wrapper", "dists");
  const found = [];
  if (existsSync(distsRoot)) {
    for (const distEntry of readdirSync(distsRoot, { withFileTypes: true })) {
      if (!distEntry.isDirectory() || !distEntry.name.startsWith("gradle-")) continue;
      const distDir = join(distsRoot, distEntry.name);
      for (const hashEntry of readdirSync(distDir, { withFileTypes: true })) {
        if (!hashEntry.isDirectory()) continue;
        const cand = join(distDir, hashEntry.name, `gradle-${distEntry.name.replace(/^gradle-/, "").replace(/-bin$/, "")}`);
        const lib = join(cand, "lib");
        if (!existsSync(lib)) continue;
        const launcher = readdirSync(lib).find((f) => /^gradle-launcher-.*\.jar$/.test(f));
        if (launcher) found.push({ home: cand, lib, version: basename(cand).replace(/^gradle-/, ""), launcherJar: join(lib, launcher) });
      }
    }
  }
  found.sort((a, b) => {
    if (preferredVersion) {
      if (a.version === preferredVersion && b.version !== preferredVersion) return -1;
      if (b.version === preferredVersion && a.version !== preferredVersion) return 1;
    }
    return b.version.localeCompare(a.version, undefined, { numeric: true });
  });
  return found[0] || null;
}

function findManifestGradleZip(dep) {
  const candidates = [];
  const wrapperDir = join(homedir(), ".gradle", "wrapper", "dists", `${dep.id}-${dep.version}-bin`);
  for (const base of [join(homedir(), ".zcode-android", "deps-cache"), wrapperDir]) {
    if (!existsSync(base)) continue;
    candidates.push(join(base, dep.file));
    for (const e of readdirSync(base, { withFileTypes: true })) {
      if (e.isDirectory()) candidates.push(join(base, e.name, dep.file));
    }
  }
  for (const file of candidates) {
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const buf = readFileSync(file);
    if (buf.length === dep.bytes && sha256Hex(buf) === dep.sha256) return file;
  }
  return null;
}

function startLoopbackMavenRepo(repoDir) {
  const requests = [];
  const server = createHttpServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
    const entry = { method: req.method, path: urlPath, status: 404 };
    requests.push(entry);
    if (req.method !== "GET" && req.method !== "HEAD") {
      entry.status = 405;
      res.writeHead(405);
      res.end();
      return;
    }
    const rel = urlPath.startsWith("/repo/") ? urlPath.slice("/repo/".length) : "";
    const abs = rel ? resolve(repoDir, rel) : null;
    if (!rel || !abs) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    const serveBuf = (buf, type) => {
      entry.status = 200;
      res.writeHead(200, { "content-type": type, "content-length": buf.length });
      if (req.method === "HEAD") res.end();
      else res.end(buf);
    };
    if (abs.startsWith(repoDir + sep) && existsSync(abs) && statSync(abs).isFile()) {
      const buf = readFileSync(abs);
      serveBuf(buf, abs.endsWith(".pom") ? "application/xml" : "application/java-archive");
      return;
    }
    if (rel.endsWith(".sha1")) {
      const dataRel = rel.slice(0, -".sha1".length);
      const dataAbs = resolve(repoDir, dataRel);
      if (dataAbs.startsWith(repoDir + sep) && existsSync(dataAbs) && statSync(dataAbs).isFile()) {
        serveBuf(Buffer.from(sha1Hex(readFileSync(dataAbs)), "utf8"), "text/plain");
        return;
      }
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolveP, rejectP) => {
    server.once("error", rejectP);
    server.listen(0, "127.0.0.1", () => {
      resolveP({
        server,
        port: server.address().port,
        url: `http://127.0.0.1:${server.address().port}/repo`,
        requests,
      });
    });
  });
}

function runShellBash(script, env, cwd, timeoutMs = 240_000) {
  try {
    const stdout = execFileSync("/bin/bash", ["--noprofile", "--norc", "-c", script], {
      cwd, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      status: typeof error.status === "number" ? error.status : -1,
      stdout: String(error.stdout || ""),
      stderr: `${String(error.stderr || "")}\n${String(error.message || error)}`,
      signal: error.signal || null,
    };
  }
}

// Gradle 运行期间同进程要响应 127.0.0.1 回环 Maven HTTP 请求，必须用异步 spawn 让出事件循环（不能 execFileSync）。
function runShellBashAsync(script, env, cwd, timeoutMs = 180_000) {
  return new Promise((resolveP) => {
    const child = spawn("/bin/bash", ["--noprofile", "--norc", "-c", script], {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* 忽略 */ }
      try { child.kill("SIGKILL"); } catch { /* 忽略 */ }
    }, timeoutMs);
    child.stdout.on("data", (c) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
    child.on("error", (err) => {
      clearTimeout(timer);
      stderr += `\nspawn error: ${err.message}`;
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolveP({ status: timedOut ? -1 : (code ?? -1), stdout, stderr: timedOut ? `${stderr}\n[超时 ${timeoutMs}ms 已杀进程组]` : stderr, signal });
    });
  });
}

function readLauncherCalls(logDir) {
  if (!existsSync(logDir)) return [];
  const out = [];
  for (const name of readdirSync(logDir).sort()) {
    if (!name.endsWith(".meta")) continue;
    const meta = readFileSync(join(logDir, name), "utf8").split("\n");
    const argvFile = join(logDir, name.slice(0, -".meta".length) + ".argv");
    const raw = readFileSync(argvFile);
    const args = raw.length ? raw.toString("utf8").split("\0").slice(0, -1) : [];
    out.push({ file: name, tool: meta[0], jdkHome: meta[1], gradleUserHome: meta[2], zcodeJavaTool: meta[3], args });
  }
  return out;
}

test("JDB × 项目 Gradle 入口：真 gradle() classes/build -x test、项目 gradle-home Maven 缓存 jar、startProjectJdb break/continue/locals/stop 与临时目录 classpath 拒绝", { timeout: 360_000 }, async (t) => {
  const jdk17 = resolveJdkHome(17);
  assert.ok(jdk17, "本机找不到 JDK 17（resolveJdkHome(17) 为 null），无法执行真实 Gradle/JDB JDK17 链");
  const jdk17Real = realpathSync(jdk17);
  const hostJavaBin = join(jdk17Real, "bin", "java");
  assert.ok(existsSync(hostJavaBin), `JDK17 缺少 bin/java：${hostJavaBin}`);
  const jdk17ReleaseText = readFileSync(join(jdk17Real, "release"), "utf8");
  const hostJavaVersion = /JAVA_VERSION="([^"]+)"/.exec(jdk17ReleaseText)?.[1] || "unknown";
  assert.match(hostJavaVersion, /^17(\.|$)/, `项目 JDB 运行时是 JDK17（class major 61），host JDK 版本不符：${hostJavaVersion}`);

  const jdkDep = depById("jdk");
  const gradleDep = depById("gradle");

  const base = makeTempDir("zc-jdb-gradle-e2e-");
  const appDir = join(base, "app");
  const appHome = join(appDir, "files", "home");
  const nativeDir = join(base, "native");
  const binDir = join(appDir, "files", "bin");
  const launcherLogDir = join(base, "launcher-calls");
  const workspace = join(appHome, ".zcode", "workspace", "java-gradle-proj");
  for (const dir of [appHome, nativeDir, binDir, launcherLogDir, workspace]) mkdirSync(dir, { recursive: true });

  let outsideTmp = null;
  let mavenHttp = null;
  let server = null;

  t.after(async () => {
    try { if (server) await server.close("test teardown"); } catch { /* 尽力清理 */ }
    if (mavenHttp) {
      try { mavenHttp.server.closeAllConnections?.(); } catch { /* 忽略 */ }
      try { mavenHttp.server.close(); } catch { /* 忽略 */ }
    }
    try { rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ }
    if (outsideTmp) {
      try { rmSync(outsideTmp, { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
  });

  // ── 1. 隔离 nativeDir：libzcguard.so + 可信 guard-rules.json + libzcjava.so（Mac exec 转发并记录调用）──
  writeProjectGuardFixture(nativeDir, appDir);
  const hostBinDir = join(jdk17Real, "bin");
  const launcherScript = `#!/bin/sh
# Mac 测试侧 libzcjava.so exec 转发：按 java.c choose_tool 规则选工具，记录参数/env 后 exec 真 host JDK17 工具。
tool="\${ZCODE_JAVA_TOOL:-}"
case "$tool" in
  java|javac|jar|jmod|jlink|keytool|jshell) ;;
  *)
    raw="\${0##*/}"
    case "$raw" in
      java|javac|jar|jmod|jlink|keytool|jshell) tool="$raw" ;;
      *) tool=java ;;
    esac
    ;;
esac
out="${launcherLogDir}/call-$$"
{
  printf '%s\\n' "$tool"
  printf '%s\\n' "\${ZCODE_JDK_HOME:-}"
  printf '%s\\n' "\${GRADLE_USER_HOME:-}"
  printf '%s\\n' "\${ZCODE_JAVA_TOOL:-}"
} > "$out.meta"
: > "$out.argv"
for a in "$@"; do printf '%s\\0' "$a" >> "$out.argv"; done
export PATH="\${PATH:-}:/usr/bin:/bin:/usr/sbin:/sbin"
exec "${hostBinDir}/$tool" "$@"
`;
  writeFileSync(join(nativeDir, "libzcjava.so"), launcherScript, { mode: 0o755 });
  chmodSync(join(nativeDir, "libzcjava.so"), 0o755);
  for (const tool of ["java", "javac", "jar", "jmod", "jlink", "keytool", "jshell"]) {
    symlinkSync(join(nativeDir, "libzcjava.so"), join(binDir, tool));
  }

  // 真实 prepareProjectTools / prepareJavaTools（与引擎启动 main.mjs 同一函数）。
  const projectToolsRes = prepareProjectTools({ home: appHome, log: () => {} });
  const javaToolsRes = prepareJavaTools({ home: appHome, log: () => {} });
  assert.ok(projectToolsRes.functions?.functions, "prepareProjectTools 必须写出 project-tools.sh");
  assert.ok(javaToolsRes.functions?.functions, "prepareJavaTools 必须写出 java-tools.sh");
  const javaToolsSh = readFileSync(javaToolsRes.functions.functions, "utf8");
  assert.match(javaToolsSh, /^gradle\(\) \{/m, "java-tools.sh 必须包含真实生成的 gradle() 函数");

  const shellEnv = {
    HOME: appHome,
    JAVA_HOME: jdk17Real,
    TMPDIR: tmpdir(),
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ZCODE_PROJECT_DIR: workspace,
    ZCODE_ENGINE_DIR: ENGINE_DIR,
    ZCODE_NATIVE_DIR: nativeDir,
    ZCODE_NODE_BIN: process.execPath,
    ZCODE_DEP_SPEEDTEST: "0",
  };

  // 确认 PATH 上的 java 启动器就是 <appDir>/files/bin/java，且 gradle 是 shell 函数而非外部二进制。
  const prelude = `. '${join(appHome, ".zcode", "project-tools.sh")}'; . '${join(appHome, ".zcode", "java-tools.sh")}';`;
  const typeProbe = runShellBash(`${prelude} type -t gradle; type -P java; zc_project_cache`, shellEnv, workspace);
  assert.equal(typeProbe.status, 0, `bash 加载 project-tools/java-tools 失败：${typeProbe.stderr}`);
  const probeLines = typeProbe.stdout.trim().split("\n");
  assert.equal(probeLines[0], "function", `gradle 必须是 shell 函数：${typeProbe.stdout}`);
  assert.equal(probeLines[1], join(binDir, "java"), `command java 必须走 files/bin 启动器：${typeProbe.stdout}`);
  const projectCache = probeLines[2];
  const depOpts = { home: appHome, cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } };
  assert.equal(projectCache, dirname(dirname(depDir("jdk", depOpts))), "zc_project_cache 必须等于项目桶目录（depDir 的上两级）");
  const bucket = projectCache;
  const projectGradleHome = join(projectCache, "gradle-home");

  // ── 2. 项目级依赖准备：android-sdk 走真 ensureDep；gradle/jdk 明确区分来源 ──
  const ensureLogs = [];
  const sdkDepResult = await ensureDep({
    id: "android-sdk", home: appHome, cwd: workspace,
    env: { ...shellEnv }, log: (line) => ensureLogs.push(line),
  });
  assert.equal(isInstalled("android-sdk", depOpts), true, "android-sdk 必须经真 ensureDep 安装并通过 marker 校验");
  assert.equal(sdkDepResult.dir, depDir("android-sdk", depOpts));

  // 优先离线清单 zip + ensureDep；没有时明确回退本机已缓存 Gradle 并用诚实 marker（shell zc_dep_ensure 快路）。
  const manifestZip = findManifestGradleZip(gradleDep);
  let gradleChainMode = null;
  let gradleUsedVersion = null;
  const offlineEnsureOnlyCheck = await ensureDep({
    id: "gradle", onlyIfInstalled: true, home: appHome, cwd: workspace, env: { ...shellEnv }, log: () => {},
  });

  if (manifestZip) {
    const installed = await ensureDep({
      id: "gradle", source: manifestZip, home: appHome, cwd: workspace,
      env: { ...shellEnv }, log: (line) => ensureLogs.push(line),
    });
    assert.equal(isInstalled("gradle", depOpts), true, "经 ensureDep 安装清单 Gradle 后必须通过 marker 校验");
    gradleChainMode = "ensureDep-manifest-gradle";
    gradleUsedVersion = installed.dep.version;
  } else {
    const hostGradle = findCachedGradleDistribution(gradleDep.version);
    assert.ok(hostGradle, `本机既无离线清单 Gradle ${gradleDep.version} zip，也无已缓存 Gradle 发行目录，无法执行真实 Gradle 链（明确失败，不伪造通过）`);
    const gradleDir = depDir("gradle", depOpts);
    mkdirSync(gradleDir, { recursive: true });
    symlinkSync(hostGradle.lib, join(gradleDir, "lib"));
    assert.equal(basename(hostGradle.launcherJar), `gradle-launcher-${hostGradle.version}.jar`);
    // 诚实 marker：version 写真实 Gradle 版本，不冒充 9.9.3；gradle shell 快路只看 marker 文件存在（java-tools.mjs 第 49 行）。
    writeFileSync(join(gradleDir, ".zcode-dep.json"), JSON.stringify({
      version: hostGradle.version,
      provenance: "host-cached-gradle-wrapper-distribution",
      manifestVersion: gradleDep.version,
      manifestSha256: gradleDep.sha256,
      hostGradleLibDir: hostGradle.lib,
    }, null, 2));
    gradleChainMode = "host-cached-gradle-in-project-shell-function";
    gradleUsedVersion = hostGradle.version;
  }

  // 项目 JDK17 布局映射（隔离在临时 bucket/deps/jdk，绝不触碰 host JDK 目录本身）。
  const projectJdkDir = depDir("jdk", depOpts);
  mkdirSync(join(projectJdkDir, "bin"), { recursive: true });
  mkdirSync(join(projectJdkDir, "lib"), { recursive: true });
  copyFileSync(join(jdk17Real, "release"), join(projectJdkDir, "release"));
  for (const name of ["libinstrument", "libjdwp"]) {
    const src = join(jdk17Real, "lib", `${name}.dylib`);
    assert.ok(existsSync(src), `host JDK17 缺少真实动态库 ${src}`);
    copyFileSync(src, join(projectJdkDir, "lib", `${name}.so`));
  }
  writeFileSync(join(projectJdkDir, ".zcode-dep.json"), JSON.stringify({
    version: jdkDep.version,
    sha256: jdkDep.sha256,
    hostLayoutMapping: "macOS JDK17 libinstrument.dylib/libjdwp.dylib copied to .so layout names; libzcjava.so execs host JDK17",
    hostJavaVersion,
  }, null, 2));
  assert.equal(isInstalled("jdk", depOpts), true, "项目 JDK marker 必须通过 isInstalled 校验");
  assert.equal(jdbAvailability({ appDir, workspace }).project.installed, true, "jdbAvailability 真实检查应判项目 JDK17 可用");
  // 宿主 JDK 自身绝不被 zc_java_links 改写（bin/java 仍是普通 Mach-O 可执行文件，不是软链）。
  assert.equal(lstatSync(join(jdk17Real, "bin", "java")).isSymbolicLink(), false);

  // ── 3. 真实 Maven 依赖 jar/POM/父 POM 链 → 回环 HTTP Maven 仓库（零外网，Gradle 下载进项目 gradle-home）──
  const artifact = findHostMavenArtifact(GROUP_ID, ARTIFACT_ID, PREFERRED_VERSION);
  const jarBuf = readFileSync(artifact.jar);
  const expectedMavenSha1 = artifact.hashDir;
  assert.match(expectedMavenSha1, /^[0-9a-f]{40}$/, "Gradle files-2.1 缓存目录名应为构件 SHA-1");
  assert.equal(sha1Hex(jarBuf), expectedMavenSha1, "本机缓存 Maven jar 的 SHA-1 必须与 Gradle 缓存目录指纹一致");

  const seedRepoDir = join(base, "seed-maven-repo");
  // 校验构件 POM 无 compile/runtime 非可选依赖（commons-io 2.16.1 只有 test 依赖），保证依赖闭包完整。
  const mainPomXml = readFileSync(artifact.pom, "utf8");
  const depBlocks = mainPomXml.match(/<dependency>[\s\S]*?<\/dependency>/g) || [];
  for (const block of depBlocks) {
    const scope = tagText(block, "scope") || "compile";
    const optional = tagText(block, "optional") === "true";
    assert.ok(scope === "test" || scope === "provided" || optional, `测试选定的种子构件含非测试传递依赖（${scope}），需补齐闭包：${block}`);
  }

  const seedArtifactIntoRepo = (g, a, v, jarSrc, pomSrc) => {
    const dir = join(seedRepoDir, ...g.split("."), a, v);
    mkdirSync(dir, { recursive: true });
    if (jarSrc) copyFileSync(jarSrc, join(dir, `${a}-${v}.jar`));
    if (pomSrc) copyFileSync(pomSrc, join(dir, `${a}-${v}.pom`));
  };
  seedArtifactIntoRepo(artifact.groupId, artifact.artifactId, artifact.version, artifact.jar, artifact.pom);
  // Gradle 解析 POM 模型时会读取父 POM 与 dependencyManagement 中 scope=import 的 BOM POM；全部按本机缓存原 POM 逐字节播种。
  {
    const propsMemo = new Map();
    const ownProperties = (xml) => {
      const pm = xml.match(/<properties>([\s\S]*?)<\/properties>/);
      if (!pm) return {};
      const out = {};
      for (const m of pm[1].matchAll(/<([A-Za-z0-9_.-]+)>\s*([^<]*?)\s*<\/\1>/g)) out[m[1]] = m[2];
      return out;
    };
    const propsOfNode = (g, a, v) => {
      const key = `${g}:${a}:${v}`;
      if (propsMemo.has(key)) return propsMemo.get(key);
      const pomPath = findHostPom(g, a, v);
      assert.ok(pomPath, `本机 Gradle 缓存缺 POM ${key}，离线 POM 元数据不完整`);
      const xml = readFileSync(pomPath, "utf8");
      let merged = {};
      const pm = xml.match(/<parent>([\s\S]*?)<\/parent>/);
      if (pm) merged = { ...propsOfNode(tagText(pm[1], "groupId"), tagText(pm[1], "artifactId"), tagText(pm[1], "version")) };
      merged = { ...merged, ...ownProperties(xml) };
      propsMemo.set(key, merged);
      return merged;
    };
    const resolveProps = (value, props, fallbackVersion) => {
      let s = String(value || "");
      for (let i = 0; i < 8 && /\$\{[^}]+\}/.test(s); i++) {
        s = s.replace(/\$\{([^}]+)\}/g, (_, k) => k === "project.version" ? fallbackVersion : (props[k] ?? `\${${k}}`));
      }
      return s;
    };
    const seen = new Set();
    const seedPomNode = (g, a, v) => {
      const key = `${g}:${a}:${v}`;
      if (seen.has(key)) return;
      seen.add(key);
      const pomPath = findHostPom(g, a, v);
      assert.ok(pomPath, `本机 Gradle 缓存缺 POM/BOM ${key}（父 POM 或 import BOM 依赖缺失），离线元数据链不完整`);
      seedArtifactIntoRepo(g, a, v, null, pomPath);
      const xml = readFileSync(pomPath, "utf8");
      const props = propsOfNode(g, a, v);
      const pm = xml.match(/<parent>([\s\S]*?)<\/parent>/);
      if (pm) seedPomNode(tagText(pm[1], "groupId"), tagText(pm[1], "artifactId"), tagText(pm[1], "version"));
      const dmBlocks = xml.match(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g) || [];
      for (const dm of dmBlocks) {
        for (const db of dm.match(/<dependency>[\s\S]*?<\/dependency>/g) || []) {
          const type = tagText(db, "type");
          const scope = tagText(db, "scope");
          if (type === "pom" && scope === "import") {
            const bg = resolveProps(tagText(db, "groupId"), props, v);
            const ba = resolveProps(tagText(db, "artifactId"), props, v);
            const bv = resolveProps(tagText(db, "version"), props, v);
            assert.ok(bg && ba && bv && !bg.includes("${") && !bv.includes("${"), `BOM 坐标属性未解析成功：${db} props=${JSON.stringify(props)}`);
            seedPomNode(bg, ba, bv);
          }
        }
      }
    };
    seedPomNode(artifact.groupId, artifact.artifactId, artifact.version);
  }

  mavenHttp = await startLoopbackMavenRepo(seedRepoDir);

  // ── 4. 写纯 Java 单模块工程源码与 Gradle 构建脚本（绝不用 javac 直接编工程）──
  const mainClass = "com.example.demo.AppMain";
  const srcDir = join(workspace, "src", "main", "java", "com", "example", "demo");
  mkdirSync(srcDir, { recursive: true });
  const javaSrc = [
    "package com.example.demo;",
    "",
    "import org.apache.commons.io.FilenameUtils;",
    "",
    "public class AppMain {",
    "  static int addTax(int base, int rate) {",
    "    int tax = base * rate / 100;",
    "    return base + tax;",
    "  }",
    "",
    "  public static void main(String[] args) {",
    '    String path = args.length > 0 ? args[0] : "/tmp/invoice.final.txt";',
    "    String ext = FilenameUtils.getExtension(path);",
    "    int subtotal = 40;",
    "    int total = addTax(subtotal, 15);",
    '    String summary = FilenameUtils.getBaseName(path) + "." + ext + "=" + total;',
    '    System.out.println("APP_OUT=" + summary);',
    "  }",
    "}",
    "",
  ];
  writeFileSync(join(srcDir, "AppMain.java"), javaSrc.join("\n"));
  writeFileSync(join(workspace, "settings.gradle"), "rootProject.name = 'jdb-gradle-e2e'\n");
  writeFileSync(join(workspace, "build.gradle"), [
    "plugins {",
    "    id 'java'",
    "}",
    "",
    "repositories {",
    "    maven {",
    "        name = 'loopbackSeedMaven'",
    `        url = uri('${mavenHttp.url}')`,
    "        allowInsecureProtocol = true",
    "    }",
    "}",
    "",
    "java {",
    "    sourceCompatibility = JavaVersion.VERSION_17",
    "    targetCompatibility = JavaVersion.VERSION_17",
    "}",
    "",
    "dependencies {",
    `    implementation '${artifact.groupId}:${artifact.artifactId}:${artifact.version}'`,
    "}",
    "",
    "tasks.withType(JavaCompile).configureEach {",
    "    options.release = 17",
    "    options.encoding = 'UTF-8'",
    "    options.debug = true",
    "    options.debugOptions.debugLevel = 'source,lines,vars'",
    "}",
    "",
  ].join("\n"));

  // ── 5. 用生成的真实 gradle() shell 函数跑 classes 与 build -x test ──
  const gradleRuns = [];
  const runGradle = async (label, taskArgs) => {
    const res = await runShellBashAsync(`${prelude} cd '${workspace}' && gradle ${taskArgs.map((a) => `'${a}'`).join(" ")}`, shellEnv, workspace);
    gradleRuns.push({ label, args: taskArgs, status: res.status, stdout: res.stdout, stderr: res.stderr });
    assert.equal(
      res.status, 0,
      `${label}（真实 gradle() 函数）失败，exit=${res.status} signal=${res.signal}：\n--- stdout ---\n${res.stdout.slice(-6000)}\n--- stderr ---\n${res.stderr.slice(-6000)}`,
    );
    return res;
  };

  // 5a. gradle classes（首次经回环 HTTP 把真实 Maven jar 下载进项目 gradle-home 缓存）。
  await runGradle("gradle classes", ["classes", "--console=plain"]);
  const classesDir = join(workspace, "build", "classes", "java", "main");
  const mainClassFile = join(classesDir, "com", "example", "demo", "AppMain.class");
  assert.ok(existsSync(mainClassFile), `gradle classes 后缺少 ${mainClassFile}`);
  const classHead = Buffer.alloc(8);
  {
    const full = readFileSync(mainClassFile);
    full.copy(classHead, 0, 0, 8);
  }
  assert.equal(classHead.readUInt32BE(0), 0xcafebabe, "Gradle 产物必须是合法 class");
  assert.equal(classHead.readUInt16BE(6), 61, `options.release=17 应产出 major 61（JDK17），实际 ${classHead.readUInt16BE(6)}`);

  // 镜像 init 脚本由真实 zc_gradle_mirrors 写入项目 gradle-home/init.d。
  const mirrorInitFile = join(projectGradleHome, "init.d", "zcode-mirrors.gradle");
  assert.ok(existsSync(mirrorInitFile), "gradle() 的 zc_gradle_mirrors 必须写项目 gradle-home/init.d/zcode-mirrors.gradle");
  assert.equal(
    readFileSync(mirrorInitFile, "utf8"),
    readFileSync(join(ENGINE_DIR, "build-tools", "gradle-mirrors.gradle"), "utf8"),
    "项目 gradle-home 的镜像脚本内容必须与引擎包内脚本一致",
  );

  // 项目 gradle-home 下真实 Maven 缓存 jar：caches/modules-2/files-2.1/.../<sha1>/commons-io-<ver>.jar。
  const cachedJars = walkRegularJars(join(projectGradleHome, "caches", "modules-2", "files-2.1"))
    .filter((p) => p.includes(`${sep}files-2.1${sep}${artifact.groupId}${sep}${artifact.artifactId}${sep}`) && !/-sources\.jar$|-javadoc\.jar$/.test(p));
  assert.ok(cachedJars.length >= 1, `项目 gradle-home 的 modules-2/files-2.1 下没找到 Gradle 下载缓存的 ${artifact.artifactId} jar`);
  const mavenJar = realpathSync(cachedJars[0]);
  assert.ok(mavenJar.startsWith(realpathSync(projectGradleHome) + sep), `Maven jar 必须在项目 gradle-home 下：${mavenJar}`);
  assert.ok(isAbsolute(mavenJar), `classpath 条目必须是绝对路径：${mavenJar}`);
  assert.equal(mavenJar, realpathSync(mavenJar), "classpath 条目必须是真实路径（不含软链别名）");
  assertNoSymlinkChain(realpathSync(projectGradleHome), mavenJar);
  const jarBytes = readFileSync(mavenJar);
  assert.equal(sha256Hex(jarBytes), sha256Hex(jarBuf), "项目 gradle-home 缓存 jar 内容必须与本机 Maven 原 jar 逐字节一致");
  assert.equal(sha1Hex(jarBytes), expectedMavenSha1, "项目 gradle-home 缓存 jar SHA-1 必须等于 Maven SHA-1");
  assert.equal(basename(dirname(mavenJar)), expectedMavenSha1, "Gradle files-2.1 目录应为该 jar 的 SHA-1");

  const jarHttpGetsAfterClasses = mavenHttp.requests.filter((r) => r.method === "GET" && r.status === 200 && r.path.endsWith(`${artifact.artifactId}-${artifact.version}.jar`)).length;
  assert.ok(jarHttpGetsAfterClasses >= 1, `Gradle 必须经回环 Maven 仓库 HTTP GET 下载 ${artifact.artifactId} jar 进项目缓存，而不是手工拷贝`);

  // 确认 classesDir 的 class 是由 Gradle 启动器（libzcjava.so）经 GradleMain 构建出来的。
  const launcherCallsAfterBuildsStart = readLauncherCalls(launcherLogDir);
  const gradleMainCalls = launcherCallsAfterBuildsStart.filter((c) => c.args.includes("org.gradle.launcher.GradleMain"));
  assert.ok(gradleMainCalls.length >= 1, "必须抓到经 libzcjava.so 启动器运行 org.gradle.launcher.GradleMain 的调用");
  assert.ok(gradleMainCalls.every((c) => c.jdkHome === projectJdkDir && c.gradleUserHome === projectGradleHome),
    `gradle() 调用启动器时 ZCODE_JDK_HOME / GRADLE_USER_HOME 必须指向本项目目录：${JSON.stringify(gradleMainCalls.map((c) => ({ jdkHome: c.jdkHome, gradleUserHome: c.gradleUserHome })))}`);
  assert.ok(gradleMainCalls[0].args.includes("classes"), "第一次 GradleMain 参数必须含 classes");

  // 5b. gradle build -x test --offline：强制只用项目 gradle-home 缓存（离线、零 HTTP 请求），并打出 jar。
  const httpCountBeforeOffline = mavenHttp.requests.length;
  await runGradle("gradle build -x test --offline", ["build", "-x", "test", "--offline", "--console=plain"]);
  const jarOutDir = join(workspace, "build", "libs");
  const builtJars = existsSync(jarOutDir) ? readdirSync(jarOutDir).filter((f) => f.endsWith(".jar")) : [];
  assert.ok(builtJars.length >= 1, `gradle build -x test 必须生成项目 jar（build/libs）：${builtJars}`);
  assert.ok(existsSync(mainClassFile), "build 后 build/classes/java/main 仍在");
  assert.equal(mavenHttp.requests.length, httpCountBeforeOffline, `--offline 构建不得发出任何 Maven HTTP 请求（实际新增 ${mavenHttp.requests.length - httpCountBeforeOffline} 条）`);
  const jarGetsTotalAfterOffline = mavenHttp.requests.filter((r) => r.method === "GET" && r.status === 200 && r.path.endsWith(`${artifact.artifactId}-${artifact.version}.jar`)).length;
  assert.equal(jarGetsTotalAfterOffline, jarHttpGetsAfterClasses);
  const allGradleMainCalls = readLauncherCalls(launcherLogDir).filter((c) => c.args.includes("org.gradle.launcher.GradleMain"));
  assert.ok(allGradleMainCalls.length >= 2, "至少应抓到 classes 与 build 两次真实 GradleMain 调用");
  assert.ok(allGradleMainCalls.some((c) => c.args.includes("build") && c.args.includes("-x") && c.args.includes("test") && c.args.includes("--offline")),
    `第二次 GradleMain 参数必须真实包含 build -x test --offline：${JSON.stringify(allGradleMainCalls.map((c) => c.args))}`);

  // ── 6. JDB：createJdbServer + 真实 jdbAvailability/jdbDependencyRoots + startProjectJdb ──
  const realDependencyRoots = (runtime) => jdbDependencyRoots({ appDir, workspace, runtime });
  assert.ok(realDependencyRoots("project").map((p) => realpathSync(p)).includes(realpathSync(projectGradleHome)),
    "生产 jdbDependencyRoots(project) 必须包含项目 gradle-home（Maven 缓存 jar 的合法来源）");

  // 工作区与项目依赖根之外的临时目录（用系统临时目录，确保不在 workspace 和 bucket 内）。
  outsideTmp = realpathSync(mkdtempSync(join(tmpdir(), "zc-jdb-cp-reject-")));
  const outsideClasses = join(outsideTmp, "classes");
  mkdirSync(join(outsideClasses, "com", "example", "demo"), { recursive: true });
  copyFileSync(mainClassFile, join(outsideClasses, "com", "example", "demo", "AppMain.class"));
  const outsideJar = join(outsideTmp, `commons-io-copy-${artifact.version}.jar`);
  copyFileSync(mavenJar, outsideJar);
  assert.ok(!outsideTmp.startsWith(realpathSync(workspace) + sep) && !outsideTmp.startsWith(realpathSync(bucket) + sep), "负例临时目录必须在允许根之外");

  const projectAdapterCalls = [];
  const adapters = {
    project: (opts) => {
      projectAdapterCalls.push(opts);
      return startProjectJdb({
        appDir, nativeDir, engineDir: ENGINE_DIR,
        workspace: opts.workspace, classPath: opts.classPath, mainClass: opts.mainClass, args: opts.args,
      });
    },
  };

  server = createJdbServer({
    workspace,
    availability: () => jdbAvailability({ appDir, workspace }),
    dependencyRoots: realDependencyRoots,
    adapters,
  });
  assert.equal(server.tools.length, 16, "JDB server 应提供完整 16 工具");

  // 负例 1：外部临时目录本身（及里面的 classes 目录）作 classPath —— 仍拒，且在调用 startProjectJdb 前拦截。
  const badDirStart = await server.callTool("jdb_start", {
    runtime: "project", mainClass, classPath: [classesDir, outsideTmp],
  });
  assert.equal(badDirStart.isError, true, `临时目录 classpath 必须被拒：${badDirStart.text}`);
  assert.match(badDirStart.text, /允许的依赖根|越过工作区/);
  const badInnerClassesStart = await server.callTool("jdb_start", {
    runtime: "project", mainClass, classPath: [outsideClasses],
  });
  assert.equal(badInnerClassesStart.isError, true, `临时目录下完整 classes 目录作唯一 classpath 也必须被拒：${badInnerClassesStart.text}`);
  assert.equal(badDirStart.isError, true, `临时目录 classpath 必须被拒：${badDirStart.text}`);
  assert.match(badDirStart.text, /允许的依赖根|越过工作区/, `临时目录 classpath 拒绝原因应来自依赖根边界：${badDirStart.text}`);

  // 负例 2：同一个 Maven jar 复制到外部临时目录 —— 仍拒（证明不是只认 jar 后缀）。
  const badJarStart = await server.callTool("jdb_start", {
    runtime: "project", mainClass, classPath: [classesDir, outsideJar],
  });
  assert.equal(badJarStart.isError, true, `临时目录里的 jar classpath 必须被拒：${badJarStart.text}`);
  assert.match(badJarStart.text, /允许的依赖根|越过工作区/);

  // 负例 3：全局 ~/.gradle 里的原始 jar（不在项目 bucket 的 gradle-home 下）—— 仍拒。
  const globalGradleJarStart = await server.callTool("jdb_start", {
    runtime: "project", mainClass, classPath: [classesDir, artifact.jar],
  });
  assert.equal(globalGradleJarStart.isError, true, `全局 ~/.gradle jar（非项目 gradle-home）必须被拒：${globalGradleJarStart.text}`);
  assert.match(globalGradleJarStart.text, /允许的依赖根|越过工作区/);
  assert.equal(projectAdapterCalls.length, 0, "所有 classpath 预检负例都不得调用 startProjectJdb 或启动任何 JVM");
  assert.equal(server.hasSession(), false);

  // 正例：绝对真实 classPath = [build/classes/java/main, 项目 gradle-home Maven jar]。
  const rawClassPath = [classesDir, mavenJar];
  for (const p of rawClassPath) assert.equal(realpathSync(p), p, `classPath 条目本身已是绝对真实路径：${p}`);
  const started = parseOk(await server.callTool("jdb_start", {
    runtime: "project", mainClass, classPath: rawClassPath, args: ["/data/reports/invoice.final.txt"],
  }));
  assert.equal(started.state, "ready", JSON.stringify(started));
  assert.equal(started.classMajor, 61);
  assert.equal(projectAdapterCalls.length, 1, "合法 classPath 必须恰好调用一次真实 startProjectJdb");
  assert.deepEqual(projectAdapterCalls[0].classPath, rawClassPath, "startProjectJdb 收到的必须是预检后的绝对真实 classPath");

  // 确认 JDI helper/target 确实经 startProjectJdb 的 libzcjava.so 与 jdwp 参数拉起，且会话 classPath 不含临时目录。
  const st = parseOk(await server.callTool("jdb_state"));
  assert.deepEqual(st.classPath, rawClassPath);
  assert.ok(!JSON.stringify(st.classPath).includes(outsideTmp));
  assert.ok(!JSON.stringify(st.classPath).includes(join(bucket, "jdb-tmp")));
  const jdbTmpRoot = join(bucket, "jdb-tmp");
  assert.ok(existsSync(jdbTmpRoot) && readdirSync(jdbTmpRoot).length === 1, `会话运行期间应在项目桶 jdb-tmp 下恰有本会话目录：${jdbTmpRoot}`);

  const bpLine = javaSrc.findIndex((l) => l.includes("int total = addTax(")) + 1;
  assert.equal(bpLine, 15, "AppMain.java 断点源码行定位校验");
  parseOk(await server.callTool("jdb_break", { className: mainClass, line: bpLine }));
  assert.equal(parseOk(await server.callTool("jdb_breakpoint_list")).length, 1);

  // line 15 在 `int total = addTax(subtotal, 15);` 之前停住；line 13 已调用 Maven jar 的 FilenameUtils.getExtension。
  const hit = parseOk(await server.callTool("jdb_continue", { timeoutMs: 30_000 }));
  assert.equal(hit.kind, "stopped", JSON.stringify(hit));
  assert.equal(hit.location.line, bpLine, `断点行号必须是 ${bpLine}（真实源码行号）：${JSON.stringify(hit.location)}`);
  assert.equal(hit.location.method, "main", JSON.stringify(hit.location));

  const locals = parseOk(await server.callTool("jdb_locals"));
  assert.equal(locals.subtotal?.value, 40, `locals.subtotal 应为 40：${JSON.stringify(locals)}`);
  assert.equal(locals.ext?.value, "txt", `locals.ext 应由 Maven jar 的 FilenameUtils.getExtension 算出 txt：${JSON.stringify(locals)}`);
  assert.equal(locals.path?.value, "/data/reports/invoice.final.txt", JSON.stringify(locals));

  // 再次 continue 执行剩余代码（含 Maven jar 的 getBaseName）并运行到退出。
  const done = parseOk(await server.callTool("jdb_continue", { timeoutMs: 30_000 }));
  assert.equal(done.kind, "exited", JSON.stringify(done));
  const out = parseOk(await server.callTool("jdb_output"));
  assert.match(out.stdout, /APP_OUT=invoice\.final\.txt=46/, `目标输出必须包含 Maven jar 参与的完整计算结果：${JSON.stringify(out)}`);
  assert.doesNotMatch(out.stderr, /ClassNotFoundException|NoClassDefFoundError/);

  const stopped = parseOk(await server.callTool("jdb_stop", {}));
  assert.equal(stopped.stopped, true);
  assert.equal(server.hasSession(), false);

  // startProjectJdb 会话临时目录（bucket/jdb-tmp/<launchId>）在 stop 后由真实 session.close() 清理，空壳父目录 rmdirSync 移除。
  assert.ok(!existsSync(jdbTmpRoot) || readdirSync(jdbTmpRoot).length === 0, `jdb_stop 后本会话 jdb-tmp 不得残留：${existsSync(jdbTmpRoot) ? readdirSync(jdbTmpRoot) : []}`);

  // stop 之后临时目录 classpath 仍被拒且不再拉起新进程。
  const badAfterStop = await server.callTool("jdb_start", {
    runtime: "project", mainClass, classPath: [outsideClasses, outsideJar],
  });
  assert.equal(badAfterStop.isError, true);
  assert.match(badAfterStop.text, /允许的依赖根|越过工作区/);
  assert.equal(projectAdapterCalls.length, 1, "负例与 stop 后负例均不得再调用 startProjectJdb");

  const finalLauncherCalls = readLauncherCalls(launcherLogDir);
  const jdbTargetCalls = finalLauncherCalls.filter((c) => c.args.includes(mainClass) && !c.args.includes("GradleMain"));
  assert.equal(jdbTargetCalls.length, 1, "恰好一个真实 JDB 目标 JVM 经 libzcjava.so 启动并跑 Gradle 产物主类");
  assert.ok(jdbTargetCalls[0].args.some((a) => a.startsWith("-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=")), "目标 JVM 必须带 JDWP agentlib 参数");
  const cpIndex = jdbTargetCalls[0].args.indexOf("-cp");
  assert.ok(cpIndex >= 0, "目标 JVM 必须带 -cp 参数");
  assert.equal(jdbTargetCalls[0].args[cpIndex + 1], rawClassPath.join(":"), "目标 JVM -cp 必须是预检通过的绝对真实 classPath（build/classes/java/main + 项目 gradle-home jar）");

  console.log(JSON.stringify({
    evidence: "jdb-gradle-e2e-ok",
    gradleChainMode,
    gradleUsedVersion,
    gradleVersionMatchesManifest: gradleUsedVersion === gradleDep.version,
    manifestGradleVersion: gradleDep.version,
    manifestGradleZipOfflineAvailable: Boolean(manifestZip),
    manifestGradleZip: manifestZip,
    offlineEnsureOnlyCheckResult: offlineEnsureOnlyCheck === null ? null : offlineEnsureOnlyCheck.dir,
    gradleRunCount: gradleRuns.length,
    gradleTasksVerified: ["classes", "build -x test --offline"],
    androidSdkViaRealEnsureDep: sdkDepResult.dir,
    projectGradleHome,
    classesDir,
    builtProjectJar: join(jarOutDir, builtJars[0]),
    mavenJar,
    mavenJarSha1: sha1Hex(jarBytes),
    mavenJarSha256: sha256Hex(jarBytes),
    jdbRuntime: "project via startProjectJdb + libzcjava.so Mac exec shim -> host JDK17",
    jdbHostJavaVersion: hostJavaVersion,
    breakpoint: { className: mainClass, line: bpLine, method: hit.location.method },
    localsVerified: { subtotal: locals.subtotal.value, ext: locals.ext.value, path: locals.path.value },
    targetStdout: out.stdout.trim(),
    rejectedClassPaths: [
      "external temp dir itself outside workspace/bucket",
      "classes dir inside external temp dir",
      "Maven jar copy in external temp dir",
      `global ~/.gradle jar (${artifact.jar})`,
    ],
    precheckRejectedBeforeStartProjectJdbCount: 5,
    startProjectJdbCalls: projectAdapterCalls.length,
    jdbSessionTempDirsCleaned: true,
    macLimitations: [
      ...(gradleChainMode === "ensureDep-manifest-gradle"
        ? []
        : ["本机无匹配清单 sha256 的离线 Gradle zip，本次按 gradleChainMode 回退使用已缓存解压 Gradle 发行目录（未走清单 zip ensureDep）"]),
      "Android libzcjava.so 原生内存预算/护栏与 bionic libzcguard.so 不在 Mac 执行；libzcjava.so 为 Mac exec 转发脚本（JDI/nonce/server/startProjectJdb 全为生产代码）",
      "Android Termux JDK ELF 不可在 Mac 运行，项目 deps/jdk 为 host JDK17 布局映射（真实二进制是 host JDK17）",
      "Maven 仓库地址为本测试 127.0.0.1 回环仓库（种子 jar 为真实 Maven 缓存原件、SHA-1/SHA-256 已核对），不外连公网 Maven 镜像",
    ],
  }, null, 2));
});
