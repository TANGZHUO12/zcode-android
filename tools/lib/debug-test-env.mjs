import { existsSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const ENGINE_DIR = join(ROOT, "engine");
export const PDB_DRIVER = join(ENGINE_DIR, "pdb", "driver.py");
export const PDB_WORKER = join(ENGINE_DIR, "python-debug-worker.py");
export const JDB_JAVA = join(ENGINE_DIR, "jdb", "ZcodeJdbDriver.java");
export const JDB_JAR = join(ENGINE_DIR, "jdb", "jdb.jar");
export const NODE_BIN = process.execPath;

export function makeTempDir(prefix = "zc-debug-test-") {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function resolvePython() {
  if (process.env.ZCODE_TEST_PYTHON && existsSync(process.env.ZCODE_TEST_PYTHON)) return process.env.ZCODE_TEST_PYTHON;
  const local = join(homedir(), ".zcode-android", "build-python", "python-3.13", "bin", "python3.13");
  if (existsSync(local)) return local;
  const which = spawnSync("/usr/bin/env", ["sh", "-c", "command -v python3"], { encoding: "utf8" }).stdout.trim();
  return which || "python3";
}

function javaMajor(home) {
  try {
    const res = join(home, "release");
    const text = existsSync(res) ? (String(spawnSync("/usr/bin/sed", ["-n", "s/^JAVA_VERSION=\"\\(.*\\)\"/\\1/p", res], { encoding: "utf8" }).stdout).trim()) : "";
    if (text) return Number(text.split(".")[0]);
  } catch { /* 忽略 */ }
  return 0;
}

export function resolveJdkHome(major) {
  const envKey = major === 17 ? "ZCODE_TEST_JDK17" : "ZCODE_TEST_JDK21";
  const fromEnv = process.env[envKey];
  if (fromEnv && existsSync(join(fromEnv, "bin", "javac"))) return realpathSync(fromEnv);
  if (process.env.JAVA_HOME && javaMajor(process.env.JAVA_HOME) === major && existsSync(join(process.env.JAVA_HOME, "bin", "javac"))) {
    return realpathSync(process.env.JAVA_HOME);
  }
  const roots = [
    join(homedir(), ".dshlauncher", "tools"),
    "/Library/Java/JavaVirtualMachines",
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const names = readdirSync(root).filter((name) => name.startsWith(`jdk-${major}`)).sort().reverse();
    for (const name of names) {
      const base = join(root, name);
      const home = existsSync(join(base, "Contents", "Home")) ? join(base, "Contents", "Home") : base;
      if (existsSync(join(home, "bin", "javac")) && javaMajor(home) === major) return realpathSync(home);
    }
  }
  return null;
}

export function findCachedJdkDeb() {
  const name = "openjdk-17_17.0.21.1_aarch64.deb";
  const dirs = [
    join(homedir(), ".zcode-android", "deps-cache"),
    join(homedir(), ".zcode-android", "jdk-sources", "termux"),
    join(homedir(), ".zcode-android", "jdk-sources", "tuna"),
  ];
  return dirs.map((dir) => join(dir, name)).find((path) => existsSync(path)) || null;
}

export function groupAlive(pgid) {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitUntil(predicate, timeoutMs = 5000, label = "条件") {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 造测试用的假原生启动器目录（放在临时 nativeDir，绝不动真实安装库）：
 * - libzctool.so：解析 `run --program <rel> <tool> ...`，校验 fd3 是否透传、记录 argv/env 到 calls.jsonl，
 *   然后 shell `exec` 真实 Python（外置 Python）或 JDK21 bin/java（外置 JDK）——PID 不变、fd0/1/2/3 原样透传；
 * - libzcjava.so：记录 argv 与干净环境核对信息到 java-calls.jsonl，shell `exec` 真实 JDK17 bin/java。
 * 注意：这只是 Mac 测试把 Android 原生启动器的 exec 转发与 fd 语义搬过来跑真实目标；Android bionic/glibc/护栏本体仍须真机验证。
 */
export function makeFakeNativeDir({ nativeDir, appDir, python, java21, java17 }) {
  mkdirSync(nativeDir, { recursive: true });
  mkdirSync(join(appDir, "files", "cli-home", "jdk", "tmp"), { recursive: true });
  mkdirSync(join(appDir, "files", "cli-home", "python"), { recursive: true });

  const logZctool = join(nativeDir, "zctool-calls.jsonl");
  const zctoolScript = `#!/bin/sh
# Fake libzctool run wrapper for Mac tests: exec real Python/JDK, keep PID and all fds (incl fd3).
'${python}' -c 'import json,os,sys; p=sys.argv[1]; tag=sys.argv[2]; args=sys.argv[3:]; rec={"tag":tag,"args":args,"fd3":os.path.exists("/dev/fd/3"),"ZCODE_PROJECT_DIR":os.environ.get("ZCODE_PROJECT_DIR"),"LC_ALL":os.environ.get("LC_ALL"),"ZCODE_PYTHON_BRIDGE_TOKEN":os.environ.get("ZCODE_PYTHON_BRIDGE_TOKEN")}; open(p,"a").write(json.dumps(rec)+"\\n")' '${logZctool}' "$@"
if [ "$1" != "run" ]; then echo "fake zctool: expected run" >&2; exit 125; fi
prog="$3"
tool="$4"
if [ "$prog" = "bin/python3.13" ]; then
  shift 4
  exec '${python}' "$@"
fi
if [ "$prog" = "bin/java" ] && [ "$tool" = "jdk" ]; then
  shift 4
  exec '${java21}' "$@"
fi
echo "fake zctool: unexpected program/tool $prog $tool" >&2
exit 126
`;
  writeFileSync(join(nativeDir, "libzctool.so"), zctoolScript, { mode: 0o755 });

  const logJava = join(nativeDir, "java-calls.jsonl");
  const javaScript = `#!/bin/sh
# Fake libzcjava wrapper for Mac tests: log argv and clean env, then exec real JDK17 java.
'${python}' -c 'import json,os,sys; p=sys.argv[1]; args=[("-Dzcode.jdb.nonce=<redacted>" if a.startswith("-Dzcode.jdb.nonce=") else a) for a in sys.argv[2:]]; open(p,"a").write(json.dumps({"args":args,"env":{k:os.environ.get(k) for k in ["ZCODE_JDK_HOME","ZCODE_JAVA_TOOL","ZCODE_JDK_TMP","ZCODE_PROJECT_DIR","HOME","TMPDIR","ZCODE_JAVA_CHECK","ZCODE_JAVA_XMX","LD_PRELOAD","CLASSPATH","ZCODE_JAVA_BUDGET_MB","ZCODE_GUARD_RULES","ZCODE_GUARD_MODE","LD_LIBRARY_PATH"]}})+"\\n")' '${logJava}' "$@" 2>/dev/null
# 宿主 Mac 测试：projectCleanEnv 的 PATH 是模拟安卓的 files/bin:/system/bin，Mac 上不存在；补回宿主系统 PATH 供测试进程正常使用。Android 真机不走本脚本。
export PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"
exec '${java17}' "$@"
`;
  writeFileSync(join(nativeDir, "libzcjava.so"), javaScript, { mode: 0o755 });
  return { logZctool, logJava };
}

export function makeWorkspaceFixture(appDir, name = "ws-test") {
  const ws = join(appDir, "files", "home", ".zcode", "workspace", name);
  mkdirSync(ws, { recursive: true });
  return realpathSync(ws);
}

export function writeFakeProc(procRoot, pid, { startTime = "100001", cmdline, cwd, exe }) {
  const dir = join(procRoot, String(pid));
  mkdirSync(dir, { recursive: true });
  const rest = Array(20).fill("0");
  rest[0] = "S";
  rest[19] = String(startTime);
  writeFileSync(join(dir, "stat"), `${pid} (node) ${rest.join(" ")}\n`);
  writeFileSync(join(dir, "cmdline"), Buffer.from(cmdline.join("\u0000") + "\u0000", "utf8"));
  if (cwd) { rmSync(join(dir, "cwd"), { force: true }); symlinkSync(cwd, join(dir, "cwd")); }
  if (exe) { rmSync(join(dir, "exe"), { force: true }); symlinkSync(exe, join(dir, "exe")); }
  return dir;
}

export function writeStatusRss(procRoot, pid, rssKb) {
  const dir = join(procRoot, String(pid));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "status"), `Name:\ttest\nPid:\t${pid}\nVmRSS:\t${rssKb} kB\n`);
}

export function removeFakeProc(procRoot, pid) {
  rmSync(join(procRoot, String(pid)), { recursive: true, force: true });
}

/**
 * 造 P0-1 测试用可信护栏夹具：nativeDir/libzcguard.so（普通非软链文件）与
 * <appDir>/files/run/guard-rules.json（含非空 rw 的根护栏规则 JSON）。
 */
export function writeProjectGuardFixture(nativeDir, appDir) {
  mkdirSync(nativeDir, { recursive: true });
  const guardLib = join(nativeDir, "libzcguard.so");
  writeFileSync(guardLib, "fake-bionic-guard-marker");
  const runDir = join(appDir, "files", "run");
  mkdirSync(runDir, { recursive: true });
  const guardRules = join(runDir, "guard-rules.json");
  writeFileSync(guardRules, JSON.stringify({
    rw: [appDir, "/data/local/tmp"],
    ro: ["/proc", "/system"],
    protected: [join(appDir, "files", "engine")],
    secret: [join(appDir, "files", "run", "private")],
  }, null, 2));
  return { guardLib: realpathSync(guardLib), guardRules: realpathSync(guardRules) };
}
