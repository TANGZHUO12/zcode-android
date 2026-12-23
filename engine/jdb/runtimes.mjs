import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { toolEnvironment } from "../cli/run.mjs";
import { jdkLaunchArgs } from "../cli/jdk-launch.mjs";
import { catalogEntry, isDisabled, readRegistry, toolDir } from "../cli/state.mjs";
import { depDir, depsRoot, isInstalled, readMarker } from "../project-deps.mjs";
import { resolveRegisteredExecutable } from "../debug-runtime.mjs";
import { cleanupJdbSessionTempDir, JDB_SESSION_TMP_ID_RE, startJdbProcess } from "./process.mjs";

export { startJdbProcess, cleanupJdbSessionTempDir };

export const PROJECT_TARGET_XMX = "-Xmx512m";
export const JDB_HELPER_XMX = "-Xmx256m";
export const EXTERNAL_TARGET_HEAP = "1024m";
export const EXTERNAL_JDB_HELPER_JAR_RELATIVE = "zcode-debug/jdb.jar";
export const PROJECT_GUARD_LIB_NAME = "libzcguard.so";
export const JDB_NONCE_PROPERTY = "zcode.jdb.nonce";

function nonceJvmArg(nonce) {
  if (typeof nonce !== "string" || !/^[0-9a-f]{64}$/.test(nonce)) {
    throw new Error("JDB 会话 nonce 缺失或格式不合法（应为 256 位十六进制）");
  }
  return `-D${JDB_NONCE_PROPERTY}=${nonce}`;
}

export const JDB_TMP_PARENT_NAME = "jdb-tmp";

/** 项目 JDB 工作区必须是无 .. 段、无 NUL、非软链祖先的真实普通目录（realpath 等于规范路径）。 */
export function validateRealProjectWorkspace(workspace) {
  if (typeof workspace !== "string" || !workspace || workspace.length > 4096 || workspace.includes("\0")) {
    throw new Error("项目 JDB 工作区路径无效");
  }
  if (!isAbsolute(workspace)) throw new Error("项目 JDB 工作区必须是绝对真实路径（拒绝相对路径）");
  if (workspace.split(/[\\/]+/).some((seg) => seg === "..")) throw new Error("项目 JDB 工作区不允许包含 .. 路径段");
  const norm = resolve(workspace);
  let st = null;
  try { st = lstatSync(norm); } catch { throw new Error("项目 JDB 工作区目录不存在"); }
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("项目 JDB 工作区必须是真实目录（拒绝软链或非目录）");
  let real = null;
  try { real = realpathSync(norm); } catch { throw new Error("项目 JDB 工作区 realpath 解析失败"); }
  if (real !== norm) throw new Error("项目 JDB 工作区路径含软链祖先，必须使用真实解析路径");
  return norm;
}

/** 计算当前项目桶内本会话唯一的 jdb-tmp/<launchId> 目录布局（只验证与计算路径；目录创建在 projectJdbLaunchSpecs 核完）并防软链逃逸。 */
export function resolveProjectJdbTmpLayout({ appDir, workspace, launchId }) {
  const wsReal = validateRealProjectWorkspace(workspace);
  // 统一用 realpath(appDir) 构造 home/projects/jdbTmp（Android /data/user/0 等软链祖先下 realpath(jdkTmp) 才恒等于 jdkTmp）。
  // bucket 哈希仍由 wsReal 算得，与项目依赖桶完全一致。
  let appReal = null;
  try { appReal = realpathSync(appDir); } catch { throw new Error("App 目录不存在，无法解析项目 JDB 临时目录"); }
  const depOpts = { home: join(appReal, "files", "home"), cwd: wsReal, env: { ZCODE_PROJECT_DIR: wsReal } };
  const bucket = dirname(depsRoot(depOpts));
  if (!/^[0-9a-f]{16}$/.test(basename(bucket))) throw new Error("项目桶名称不合法");
  const projectsDir = dirname(bucket);
  const expectedProjectsDir = join(appReal, "files", "home", ".zcode", "projects");
  if (projectsDir !== expectedProjectsDir) throw new Error("项目桶路径结构不受信");

  // 所有路径检查都在 mkdir 之前完成（本函数绝不创建目录）。
  const assertRealDirIfExists = (p, label) => {
    if (!existsSync(p)) return;
    let st = null;
    try { st = lstatSync(p); } catch { throw new Error(`${label} lstat 失败（非 ENOENT 拒绝）`); }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${label} 不是真实普通目录（拒绝软链）`);
  };
  for (const p of [join(appReal, "files"), join(appReal, "files", "home"), join(appReal, "files", "home", ".zcode"), projectsDir]) {
    assertRealDirIfExists(p, "项目临时目录祖先层");
  }
  if (existsSync(projectsDir)) {
    if (realpathSync(projectsDir) !== projectsDir) throw new Error("项目桶父目录 realpath 与规范路径不一致");
  }
  assertRealDirIfExists(bucket, "项目桶目录");
  if (existsSync(bucket) && realpathSync(bucket) !== bucket) throw new Error("项目桶 realpath 与规范路径不一致");

  const jdbTmpRoot = join(bucket, JDB_TMP_PARENT_NAME);
  assertRealDirIfExists(jdbTmpRoot, "项目 jdb-tmp 父目录");
  const id = launchId || `${process.pid.toString(36)}-${randomBytes(12).toString("hex")}`;
  if (!JDB_SESSION_TMP_ID_RE.test(id)) throw new Error("JDB 会话 launchId 格式不合法");
  const jdkTmp = join(jdbTmpRoot, id);
  if (dirname(jdkTmp) !== jdbTmpRoot) throw new Error("会话临时目录路径越界");
  // mkdir 前同样检查目标路径若已存在不能是软链/非目录
  assertRealDirIfExists(jdkTmp, "项目 JDB 会话临时目录");
  return { appReal, wsReal, bucket, projectsDir, jdbTmpRoot, launchId: id, jdkTmp };
}

function projectDepOptions(appDir, workspace) {
  return { home: join(appDir, "files", "home"), cwd: workspace, env: { ZCODE_PROJECT_DIR: workspace } };
}

export function externalJdkAvailability(appDir, { helperRequired = true } = {}) {
  const entry = catalogEntry("jdk");
  const record = readRegistry(appDir)?.jdk;
  const { executable, valid } = resolveRegisteredExecutable(record, entry, "bin/java");
  const dir = toolDir(appDir, "jdk");
  const exeOk = Boolean(record && valid && executable && existsSync(join(dir, executable)));
  const helperOk = existsSync(join(dir, EXTERNAL_JDB_HELPER_JAR_RELATIVE));
  const installed = exeOk && (!helperRequired || helperOk);
  const enabled = installed && record?.enabled !== false && !isDisabled(appDir, "jdk");
  return {
    installed,
    enabled,
    // 版本取安装记录 record.version（真实已装版本），不拿 catalog displayVersion 冒充。
    version: typeof record?.version === "string" && record.version ? record.version : "unknown",
    ...(!valid ? { code: "runtime.badExecutable", message: "外置 JDK 安装记录入口路径不合法" } : {}),
  };
}

export function jdbAvailability({ appDir, workspace, env: _env } = {}) {
  const opts = projectDepOptions(appDir, workspace);
  const projectJdkDir = depDir("jdk", opts);
  const marker = readMarker(projectJdkDir);
  const markerOk = isInstalled("jdk", opts);
  const hasJdwp = existsSync(join(projectJdkDir, "lib", "libjdwp.so"));
  const projectInstalled = markerOk && hasJdwp;
  return {
    project: {
      installed: projectInstalled,
      enabled: projectInstalled,
      // 项目运行时版本取实际安装 marker 里的 version，而非清单常量。
      version: marker && typeof marker.version === "string" && marker.version ? marker.version : "unknown",
      ...(!markerOk
        ? { message: "项目 JDK 17 尚未安装到当前项目（请先运行一次 java -version 或 zc_dep_ensure jdk）" }
        : !hasJdwp
          ? { code: "runtime.missingJdwp", message: "项目 JDK 缺少 lib/libjdwp.so（老项目补库未执行）：请先运行一次 zc_dep_ensure jdk 或 java -version 自动补齐再调试" }
          : {}),
    },
    external: externalJdkAvailability(appDir, { helperRequired: true }),
  };
}

export function jdbDependencyRoots({ appDir, workspace, runtime }) {
  const opts = projectDepOptions(appDir, workspace);
  const root = depsRoot(opts); // 实际依赖根 <bucket>/deps
  const bucket = dirname(root);
  // 收窄为明确依赖目录，绝不把整个项目桶放进允许根：桶下 jdb-tmp、python-debug-*（libs/tmp 等）一律排除在 classpath 外。
  const candidates = runtime === "project"
    ? [root, join(bucket, "gradle-home")]
    : [join(bucket, "jdk-cache", "gradle-home"), join(bucket, "jdk-cache", "maven-repository")];
  const unique = [];
  for (const candidate of candidates) {
    if (existsSync(candidate) && !unique.includes(candidate)) unique.push(candidate);
  }
  return unique;
}

export function resolveProjectGuard({ appDir, nativeDir, guardRulesPath }) {
  let nativeReal;
  let appReal;
  try {
    nativeReal = realpathSync(nativeDir);
    appReal = realpathSync(appDir);
  } catch {
    throw new Error("项目 JDB 原生护栏目录或 App 目录不存在，拒绝启动无护栏 JVM");
  }
  const guardCandidate = join(nativeReal, PROJECT_GUARD_LIB_NAME);
  let guardStat;
  try {
    guardStat = lstatSync(guardCandidate);
  } catch {
    throw new Error(`项目 JDB 缺少原生护栏库（${guardCandidate}），拒绝启动无护栏目标 JVM`);
  }
  if (guardStat.isSymbolicLink() || !guardStat.isFile() || realpathSync(guardCandidate) !== guardCandidate) {
    throw new Error(`项目 JDB 原生护栏库不是可信普通文件（拒绝软链：${guardCandidate}），拒绝启动`);
  }

  const expectedRules = join(appReal, "files", "run", "guard-rules.json");
  const rulesCandidate = guardRulesPath || expectedRules;
  let realRules;
  let rulesStat;
  try {
    rulesStat = lstatSync(rulesCandidate);
    realRules = realpathSync(rulesCandidate);
  } catch {
    throw new Error(`项目 JDB 缺少原生护栏规则文件（${rulesCandidate}），拒绝启动无护栏目标 JVM`);
  }
  if (realRules !== expectedRules || rulesStat.isSymbolicLink() || !rulesStat.isFile()) {
    throw new Error(`项目 JDB 护栏规则路径不受信（必须精确为 ${expectedRules} 的普通非软链文件），拒绝启动`);
  }
  if (rulesStat.size <= 0 || rulesStat.size > 8 * 1024 * 1024) {
    throw new Error("项目 JDB 护栏规则文件为空或超大，拒绝启动");
  }
  try {
    const parsed = JSON.parse(readFileSync(realRules, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.rw) || parsed.rw.length === 0) {
      throw new Error("missing rw rules");
    }
  } catch {
    throw new Error("项目 JDB 护栏规则文件内容无效（缺少 rw 规则），拒绝启动");
  }

  return {
    LD_PRELOAD: guardCandidate,
    ZCODE_GUARD_RULES: realRules,
    ZCODE_GUARD_MODE: "enforce",
  };
}

function projectCleanEnv({ appDir, workspace, jdkHome, jdkTmp, guard, env }) {
  const out = {
    HOME: join(appDir, "files", "home"),
    TMPDIR: jdkTmp,
    ZCODE_JDK_HOME: jdkHome,
    ZCODE_JAVA_TOOL: "java",
    ZCODE_JDK_TMP: jdkTmp,
    ZCODE_PROJECT_DIR: workspace,
    PATH: `${join(appDir, "files", "bin")}:/system/bin`,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    // P0-1：经可信路径解析注入 bionic 原生护栏与规则（带 seccomp 底线），不继承外部任意 LD_PRELOAD / ZCODE_GUARD_*。
    LD_PRELOAD: guard.LD_PRELOAD,
    ZCODE_GUARD_RULES: guard.ZCODE_GUARD_RULES,
    ZCODE_GUARD_MODE: guard.ZCODE_GUARD_MODE,
  };
  for (const key of ["ANDROID_ROOT", "ANDROID_DATA"]) {
    if (typeof env?.[key] === "string" && env[key]) out[key] = env[key];
  }
  // 显式不带 ZCODE_JAVA_CHECK / ZCODE_JAVA_XMX / ZCODE_JAVA_BUDGET_MB / LD_LIBRARY_PATH / CLASSPATH。
  return out;
}

/** 项目 JDK 17（libzcjava.so）helper + 目标的完整命令/环境规格；缺可信护栏库或规则直接抛错（fail closed）。 */
export function projectJdbLaunchSpecs({ appDir, nativeDir, engineDir, workspace, classPath, mainClass, args, guardRulesPath, env = process.env, launchId = null }) {
  // 先完成护栏（fail closed）与全部路径/软链检查，检查全通过后才创建 mkdir。
  const guard = resolveProjectGuard({ appDir, nativeDir, guardRulesPath });
  const layout = resolveProjectJdbTmpLayout({ appDir, workspace, launchId });
  const appReal = layout.appReal;
  const wsReal = layout.wsReal;
  const launcher = join(nativeDir, "libzcjava.so");
  const helperJar = join(engineDir, "jdb", "jdb.jar");
  const jdkHome = depDir("jdk", { home: join(appReal, "files", "home"), cwd: wsReal, env: { ZCODE_PROJECT_DIR: wsReal } });
  const jdkTmp = layout.jdkTmp;

  // 仅在全部路径检查通过后才 mkdir；mkdir 后的复核若任何失败，自行只清理本会话目录再抛错。
  try {
    mkdirSync(jdkTmp, { recursive: true, mode: 0o700 });
    const stTmp = lstatSync(jdkTmp);
    const stRootTmp = lstatSync(layout.jdbTmpRoot);
    if (stTmp.isSymbolicLink() || !stTmp.isDirectory() || realpathSync(jdkTmp) !== jdkTmp
        || stRootTmp.isSymbolicLink() || !stRootTmp.isDirectory() || realpathSync(layout.jdbTmpRoot) !== layout.jdbTmpRoot) {
      throw new Error("项目 JDB 会话临时目录创建后校验失败（拒绝软链）");
    }
  } catch (error) {
    cleanupJdbSessionTempDir(jdkTmp, layout.jdbTmpRoot);
    throw error;
  }

  const cleanEnv = projectCleanEnv({ appDir: appReal, workspace: wsReal, jdkHome, jdkTmp, guard, env });
  return {
    appReal,
    helperJar,
    jdkTmp,
    jdbTmpRoot: layout.jdbTmpRoot,
    launchId: layout.launchId,
    workspaceReal: wsReal,
    guard,
    helper: {
      command: launcher,
      args: [JDB_HELPER_XMX, "--add-modules", "jdk.jdi", "-cp", helperJar, "ZcodeJdbDriver"],
      options: { cwd: wsReal, env: cleanEnv, name: "jdb-helper-project" },
    },
    target: (address, nonce) => ({
      command: launcher,
      args: [
        PROJECT_TARGET_XMX,
        nonceJvmArg(nonce),
        `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`,
        "-cp", classPath.join(":"), mainClass, ...args,
      ],
      options: { cwd: wsReal, env: cleanEnv, name: "jdb-target-project" },
    }),
  };
}

/** 外置 JDK 21（libzctool.so run --program <executable> jdk）：--program 与注册 executable 同源，原生护栏由 ldlaunch 自己带。 */
export function externalJdbLaunchSpecs({ appDir, nativeDir, workspace, classPath, mainClass, args, env = process.env }) {
  const record = readRegistry(appDir)?.jdk;
  const { executable, valid } = resolveRegisteredExecutable(record, catalogEntry("jdk"), "bin/java");
  if (!valid || !executable) throw new Error("外置 JDK 安装记录的 executable 入口路径不合法，拒绝启动");
  const helperJar = join(appDir, "files", "cli", "jdk", EXTERNAL_JDB_HELPER_JAR_RELATIVE);
  const home = join(appDir, "files", "cli-home", "jdk");
  const base = {
    cwd: workspace,
    env: toolEnvironment({ name: "jdk", base: env, workspaceRaw: workspace }),
  };
  const zcArgs = (tail) => ["run", "--program", executable, "jdk", ...tail];
  return {
    helperJar,
    executable,
    helper: {
      command: join(nativeDir, "libzctool.so"),
      args: zcArgs([
        ...jdkLaunchArgs(home, [], "256m"),
        "--add-modules", "jdk.jdi", "-cp", helperJar, "ZcodeJdbDriver",
      ]),
      options: base,
    },
    target: (address, nonce) => ({
      command: join(nativeDir, "libzctool.so"),
      args: zcArgs([
        ...jdkLaunchArgs(home, [], EXTERNAL_TARGET_HEAP),
        nonceJvmArg(nonce),
        `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=${address}`,
        "-cp", classPath.join(":"), mainClass, ...args,
      ]),
      options: base,
    }),
  };
}

export async function startProjectJdb({ appDir, nativeDir, engineDir, workspace, classPath, mainClass, args, guardRulesPath, env = process.env }) {
  // projectJdbLaunchSpecs 本身也放进 try：外层先算确定性 launchId 对应布局（纯检查不 mkdir），
  // 这样无论 projectJdbLaunchSpecs 内部 mkdir 前后何处抛错、还是后续检查或 startJdbProcess 抛错，都能精确只清本次目录。
  let layout = null;
  try {
    const launchId = `${process.pid.toString(36)}-${randomBytes(12).toString("hex")}`;
    layout = resolveProjectJdbTmpLayout({ appDir, workspace, launchId });
    const specs = projectJdbLaunchSpecs({ appDir, nativeDir, engineDir, workspace, classPath, mainClass, args, guardRulesPath, env, launchId });
    if (!existsSync(specs.helperJar)) throw new Error(`项目 JDK 的 JDI helper 不存在：${specs.helperJar}`);
    const jdkHome = projectJdbJdkHome(specs.appReal, specs.workspaceReal);
    if (!existsSync(join(jdkHome, "lib", "libjdwp.so"))) {
      throw new Error("项目 JDK 缺少 lib/libjdwp.so；请先运行一次 zc_dep_ensure jdk 或 java -version 补齐，不会切到外置 JDK");
    }
    return await startJdbProcess({
      helperLaunch: () => specs.helper,
      targetLaunch: specs.target,
      sessionTempDir: specs.jdkTmp,
      sessionTmpRoot: specs.jdbTmpRoot,
    });
  } catch (error) {
    if (layout && layout.jdkTmp && layout.jdbTmpRoot) {
      cleanupJdbSessionTempDir(layout.jdkTmp, layout.jdbTmpRoot);
    }
    throw error;
  }
}

function projectJdbJdkHome(appDir, workspace) {
  return depDir("jdk", projectDepOptions(appDir, workspace));
}

export async function startExternalJdb({ appDir, nativeDir, workspace, classPath, mainClass, args, env = process.env }) {
  const specs = externalJdbLaunchSpecs({ appDir, nativeDir, workspace, classPath, mainClass, args, env });
  if (!existsSync(specs.helperJar)) throw new Error(`外置 JDK 的 JDI helper 不存在：${specs.helperJar}；请重启引擎同步受管 helper 后再试`);
  return startJdbProcess({
    helperLaunch: () => specs.helper,
    targetLaunch: specs.target,
  });
}

export function createJdbAdapters({ appDir, nativeDir, engineDir, guardRulesPath, env = process.env }) {
  return {
    project: ({ workspace, classPath, mainClass, args }) => startProjectJdb({ appDir, nativeDir, engineDir, workspace, classPath, mainClass, args, guardRulesPath, env }),
    external: ({ workspace, classPath, mainClass, args }) => startExternalJdb({ appDir, nativeDir, workspace, classPath, mainClass, args, env }),
  };
}
