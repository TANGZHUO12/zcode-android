#!/usr/bin/env node
// 在这台手机上编安卓 App 的命令行——涂鸦zcode 自带的工具链。1.6.0 起编译 Java 用项目自己的 JDK（项目级依赖，
// 第一次编译时下载；A75 把「不装 JDK、借系统运行时跑 ECJ」那套退役了）。
//
// 模型那边的几个 shell 函数最后都落到这里（函数定义见 engine/build-tools.mjs）：
//     aapt2 compile -o out.zip res/values/strings.xml        （原生的 aapt2，在安装包的库目录里）
//     javac -d classes src/com/example/MainActivity.java     （项目 JDK 的 javac，经启动器 libzcjava.so）
//     d8 --min-api 24 --output dex classes.jar               （d8，借系统自带的 Java 运行时跑）
//     apksigner sign --out app.apk unsigned.apk              （apksigner，同上）
//     zc init | build | install | run | key | doctor | help   （把上面几步串起来的总命令）
// 写进脚本里时直接用这一行的形式：
//     node "$ZCODE_BUILD_TOOLS_DIR/cli.mjs" javac -d classes A.java
//
// 为什么要做成 shell 函数、而不是放进 PATH 的命令：安卓不让 App 执行自己数据目录里的程序，能执行的只有
// 安装包库目录里的那几个。把它们链接成 aapt2、javac 这样的名字倒是行得通，但那样启动的是 bash 或 node，
// 参数以 - 开头时（javac -d …、d8 --version）会先被 bash / node 自己当成选项解析掉。shell 函数没有这个问题，
// 而且上游给每条命令套的那层「快照」会把函数原样带过去。
//
// 各样东西的位置从环境变量来（引擎启动时设的），见 locate()。在这个进程之外真正干活的程序：
//   aapt2                <ZCODE_NATIVE_DIR>/libaapt2.so（共享库都在同一个目录，要给它 LD_LIBRARY_PATH）
//   javac                <ZCODE_NATIVE_DIR>/libzcjava.so（JDK 启动器；JDK 本体是项目级依赖，见 ensureJdk）
//   d8 / apksigner       <ZCODE_BUILD_TOOLS_DIR>/jars/*.jar，用 /system/bin/app_process 跑（jar 必须只读，
//                        ANDROID_DATA 要指到 App 自己的可写目录，见 docs/04「不装 JDK 的轻量工具链」）
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pack, walk } from "./apkzip.mjs";
import { scaffold } from "./scaffold.mjs";
import { scaffoldGradle } from "./gradle-scaffold.mjs";
import { certificateFingerprint, ensureSigningKey } from "./signing-key.mjs";
import { depsRoot, depById, sdkLinkTargets } from "../project-deps.mjs";

/** 带退出码的失败：[code] 原样成为这个命令的退出码。 */
export class ToolFailure extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const note = (text) => process.stderr.write(`${text}\n`);
const die = (message, code = 1) => {
  throw new ToolFailure(message, code);
};

/** 各样东西在哪。不在涂鸦zcode 里跑（或工具没装好）时给出清楚的提示。 */
export function locate(env = process.env) {
  const dir = env.ZCODE_BUILD_TOOLS_DIR;
  if (!dir) die("找不到在手机上编安卓 App 的工具（环境变量 ZCODE_BUILD_TOOLS_DIR 没有设置）：这里不是涂鸦zcode 里，或者工具没有装好。", 127);
  return {
    dir,
    jars: join(dir, "jars"),
    nativeDir: env.ZCODE_NATIVE_DIR || "",
    /** 系统的 Java 运行时放编译缓存的地方：必须是 App 自己可写的目录。 */
    artCache: env.ZCODE_ART_CACHE_DIR || join(env.TMPDIR || "/data/local/tmp", "zcode-art-cache"),
    signingDir: env.ZCODE_SIGNING_DIR || join(dir, "signing"),
    statusFile: env.ZCODE_STATUS_FILE || "",
    installStateFile: env.ZCODE_INSTALL_STATUS_FILE || "",
  };
}

// ── 真正干活的程序 ───────────────────────────────────────────────────────────
// 抽成可以替换的函数，电脑上的测试用假的顶替（那些程序只能在手机上跑）。

function inherit(extraEnv) {
  return { stdio: "inherit", env: { ...process.env, ...extraEnv } };
}

function checked(result, what) {
  if (result.error) die(`${what} 没能启动：${result.error.message}`);
  // 借系统运行时跑的那两个工具（d8、apksigner）报错时走的是安卓的「未捕获异常」处理：错误信息打印完，进程就被
  // 系统直接杀掉（SIGKILL），拿不到它本来要返回的退出码。所以被杀基本就是「出错了，原因看上面打印的信息」。
  if (result.signal) {
    if (result.signal === "SIGKILL") die(`${what} 报错退出了（系统运行时在程序出错时直接把它杀掉，看不到退出码）：原因见上面打印的信息`, 1);
    const number = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGBUS: 7, SIGFPE: 8, SIGSEGV: 11, SIGTERM: 15, SIGSYS: 31 }[result.signal] ?? 1;
    die(`${what} 被信号 ${result.signal} 结束了`, 128 + number);
  }
  return result.status ?? 1;
}

export const realRunners = {
  aapt2(t, args) {
    if (!t.nativeDir) die("找不到 aapt2（环境变量 ZCODE_NATIVE_DIR 没有设置）。", 127);
    const file = join(t.nativeDir, "libaapt2.so");
    if (!existsSync(file)) die(`找不到 aapt2：${file}`, 127);
    return checked(spawnSync(file, args, inherit({ LD_LIBRARY_PATH: t.nativeDir })), "aapt2");
  },
  /**
   * 直接跑「安卓 SDK 骨架里那个叫 aapt2 的链接」（1.6.5），**不设** LD_LIBRARY_PATH：
   * 这正是 Gradle 调它的方式，验证打包时把 RUNPATH 改成 $ORIGIN 有没有生效。
   */
  aapt2Link(t, path, args) {
    if (!existsSync(path)) die(`找不到 ${path}`, 127);
    return checked(spawnSync(path, args, inherit({})), "aapt2（骨架里的链接）");
  },
  /** 借系统自带的 Java 运行时跑 jar 里的主类。 */
  art(t, jar, mainClass, args) {
    mkdirSync(t.artCache, { recursive: true });
    const classpath = join(t.jars, jar);
    if (!existsSync(classpath)) die(`找不到 ${classpath}；工具没有装好，重启一次涂鸦zcode 试试。`, 127);
    return checked(
      spawnSync("/system/bin/app_process", ["/system/bin", mainClass, ...args], inherit({ CLASSPATH: classpath, ANDROID_DATA: t.artCache, ANDROID_ROOT: "/system" })),
      mainClass,
    );
  },
  /** JDK 里的工具（javac 等）：先确保这个项目装了 JDK，再交给安装包里的启动器。 */
  jdk(t, tool, args) {
    if (!t.nativeDir) die("找不到 Java 的启动器（环境变量 ZCODE_NATIVE_DIR 没有设置）。", 127);
    const launcher = join(t.nativeDir, "libzcjava.so");
    if (!existsSync(launcher)) die(`找不到 Java 的启动器：${launcher}`, 127);
    const home = ensureJdk();
    return checked(
      spawnSync(launcher, args, inherit({ ZCODE_JDK_HOME: home, ZCODE_JAVA_TOOL: tool })),
      tool === "javac" ? "javac（JDK）" : tool,
    );
  },
  /**
   * 内存预算的「预演」（zc doctor 用）：让启动器按 ZCODE_JAVA_XMX=auto 算一遍，不启动 JVM。
   * 预算怎么算只在启动器里（tools/native/java.c），这里只读它的结论。
   */
  budget(t) {
    if (!t.nativeDir) die("找不到 Java 的启动器（环境变量 ZCODE_NATIVE_DIR 没有设置）。", 127);
    const launcher = join(t.nativeDir, "libzcjava.so");
    if (!existsSync(launcher)) die(`找不到 Java 的启动器：${launcher}`, 127);
    const home = ensureJdk();
    const result = spawnSync(launcher, [], {
      encoding: "utf8",
      env: { ...process.env, ZCODE_JDK_HOME: home, ZCODE_JAVA_TOOL: "java", ZCODE_JAVA_XMX: "auto", ZCODE_JAVA_CHECK: "1" },
    });
    if (result.error) die(`启动器没能启动：${result.error.message}`);
    if ((result.status ?? 1) !== 0) die(String(result.stderr || "").trim() || `启动器退出码 ${result.status}`);
    const match = /heap=(-?\d+) budget=(-?\d+) used=(-?\d+)/.exec(result.stdout || "");
    if (!match) die(`启动器的输出看不懂：${JSON.stringify(String(result.stdout || "").trim())}`);
    return { heap: Number(match[1]), budget: Number(match[2]), used: Number(match[3]) };
  },
};

/**
 * 这个项目的 JDK 目录；没装就下载安装（项目级依赖，第一次编译约 92 MB，之后直接用）。
 * 安装器就是引擎里的 project-deps.mjs：来源顺序、校验值都在它那里，进度写到标准错误，模型和用户都看得到。
 */
export function ensureJdk(env = process.env) {
  if (env.ZCODE_JDK_HOME && existsSync(join(env.ZCODE_JDK_HOME, "release"))) return env.ZCODE_JDK_HOME;
  const dir = ensureDep("jdk", "JDK", (dir) => existsSync(join(dir, "release")), "第一次编译约 92 MB", env);
  if (!dir) die("JDK 安装器没有给出目录，或者装出来的不对。", 1);
  return dir;
}

/**
 * 这个项目的安卓 SDK 骨架（1.6.5）；没装就按模板拼出来（几秒钟，不下载）。
 * 装的还是 project-deps.mjs（每次都会核对骨架里那两个指向安装库目录的链接）。
 */
export function ensureSdk(env = process.env) {
  if (env.ZCODE_ANDROID_SDK_HOME && existsSync(join(env.ZCODE_ANDROID_SDK_HOME, "aapt2"))) return env.ZCODE_ANDROID_SDK_HOME;
  const dir = ensureDep("android-sdk", "安卓 SDK 骨架", (candidate) => existsSync(join(candidate, "aapt2")), "几秒钟", env);
  if (!dir) die("安卓 SDK 骨架的安装器没有给出目录，或者装出来的不对。", 1);
  return dir;
}

/** 起 project-deps.mjs 装一个项目级依赖，返回它给的目录。失败时按安装器的退出码退出。 */
function ensureDep(id, label, looksRight, hint, env) {
  const engineDir = env.ZCODE_ENGINE_DIR;
  if (!engineDir || !existsSync(join(engineDir, "project-deps.mjs"))) {
    die(`找不到 ${label} 的安装器（${join(String(engineDir || "?"), "project-deps.mjs")} 不在）：这里不是涂鸦zcode 里，或者引擎没有装好。`, 127);
  }
  const node = env.ZCODE_NODE_BIN || process.execPath;
  const result = spawnSync(node, [join(engineDir, "project-deps.mjs"), "ensure", id], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env,
  });
  if (result.error) die(`${label} 安装器没能启动：${result.error.message}`, 127);
  if ((result.status ?? 1) !== 0) die(`${label} 没装成，原因见上面的输出（${hint}）。`, result.status ?? 1);
  const dir = String(result.stdout || "").trim().split("\n").filter(Boolean).pop();
  if (!dir || !looksRight(dir)) return null;
  return dir;
}

// ── javac 的参数：默认按 Java 8 的写法编，对着 android.jar ────────────────────

/**
 * 给用户的 javac 参数补上安卓工程需要的默认值：
 *   --release 8（用户自己给了 --release / -source 就不补）、UTF-8、不做注解处理；
 *   -cp 里永远有 android.jar（用户自己的 -cp 接在后面）。
 * 问版本、问帮助时原样透传。返回参数数组。
 */
export function javacArgs(args, t) {
  if (args.some((a) => a === "-version" || a === "--version" || a === "-help" || a === "--help" || a === "-?")) return [...args];
  const user = [];
  const classpath = [];
  let hasRelease = false, hasSource = false, hasEncoding = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const value = () => {
      if (i + 1 >= args.length) die(`javac：${a} 后面少了一个值`);
      return args[++i];
    };
    if (a === "-cp" || a === "-classpath" || a === "--class-path") classpath.push(...value().split(":").filter(Boolean));
    else if (a === "--release" || a === "-source" || a === "--source") { user.push(a, value()); hasRelease = hasRelease || a === "--release"; hasSource = hasSource || a !== "--release"; }
    else if (a === "-target" || a === "--target") user.push(a, value());
    else if (a === "-encoding" || a === "--encoding") { user.push(a, value()); hasEncoding = true; }
    else user.push(a);
  }
  const out = [];
  // 不指定语言级别时和以前一样按 Java 8 编（d8 对更高级别的支持取决于 minSdk，交给用户自己开）。
  if (!hasRelease && !hasSource) out.push("--release", "8");
  if (!hasEncoding) out.push("-encoding", "UTF-8");
  out.push("-proc:none", "-cp", [join(t.jars, "android.jar"), ...classpath].join(":"));
  return [...out, ...user];
}

/** d8：没给 --lib 时让它对着 android.jar 做（它据此决定哪些调用要转写）。 */
export function d8Args(args, t) {
  const out = [...args];
  if (!out.some((a) => a === "--lib" || a === "--classpath")) out.push("--lib", join(t.jars, "android.jar"));
  return out;
}

/**
 * apksigner sign：没指定密钥时用这台手机自己的签名密钥（第一次用时生成）。
 * 补进去的选项放在子命令后面、所有文件前面——apksigner 把第一个文件之后的参数都当成又一个输入文件。
 */
export function apksignerArgs(args, t) {
  if (args[0] !== "sign") return [...args];
  const extra = [];
  if (!["--ks", "--key", "--next-signer"].some((flag) => args.includes(flag))) {
    let key;
    try {
      key = ensureSigningKey(t.signingDir);
    } catch (error) {
      die(`签名密钥还没有生成，而且这里生成不了（${error.message}）。重启一次涂鸦zcode，引擎启动时会生成。`);
    }
    extra.push("--key", key.key, "--cert", key.cert);
    note(`apksigner：用这台手机的签名密钥签名（${key.cert}）`);
  }
  if (!args.includes("--min-sdk-version")) extra.push("--min-sdk-version", "24");
  return [args[0], ...extra, ...args.slice(1)];
}

// ── zc：把几步串起来的总命令 ─────────────────────────────────────────────────

function readProject(dir) {
  const file = join(dir, "zc.json");
  if (!existsSync(file)) die(`${dir} 里没有 zc.json：先在这里执行 zc init，或者进到工程目录再来。`);
  const config = JSON.parse(readFileSync(file, "utf8"));
  for (const field of ["id", "name", "minSdk", "targetSdk", "versionCode", "versionName"]) {
    if (config[field] === undefined) die(`${file} 里少了「${field}」`);
  }
  return config;
}

/**
 * 工程里的 native 库：jniLibs/<架构>/*.so → APK 里的 lib/<架构>/<文件名>，不压缩（apkzip 会按 16 KB 对齐）。
 * 安卓只认 lib 开头、放在 lib/<架构>/ 下的 .so；名字或位置不对就在这里说清楚，别等装到手机上才发现。
 * 没有 jniLibs/ 时返回空数组（老工程照旧）。
 */
export function nativeLibraries(dir) {
  const libs = [];
  for (const entry of walk(join(dir, "jniLibs"), "", (n) => n.endsWith(".so"))) {
    const rel = `jniLibs/${entry.name}`;
    const parts = entry.name.split("/");
    const file = parts[parts.length - 1];
    if (parts.length !== 2) {
      die(`${rel} 放错地方了：.so 要直接放在 jniLibs/<架构>/ 里（比如 jniLibs/arm64-v8a/${file}），不能放在 jniLibs 根下或更深的目录里。`);
    }
    if (!file.startsWith("lib")) {
      die(`${rel} 名字不对：安卓只认 lib 开头的库名，应该叫 lib${file.slice(0, -".so".length)}.so`);
    }
    libs.push({ name: `lib/${parts[0]}/${file}`, from: entry.from, compress: false });
  }
  return libs;
}

/** 编译：资源 → Java → dex → 打包 → 签名。返回 APK 的路径。 */
export function build(dir, t, runners = realRunners, { quiet = false } = {}) {
  const config = readProject(dir);
  // Gradle 工程（zc init --gradle 建的）不走这条路：它没有 res/ 之外的资源处理、要用安卓插件。
  if (config.build === "gradle") {
    die(`${dir} 是 Gradle 工程（Kotlin / Compose），要用 gradle 编：cd ${dir} && gradle assembleDebug（产物在 app/build/outputs/apk/debug/）。`);
  }
  const buildDir = join(dir, "build");
  mkdirSync(buildDir, { recursive: true });
  // 先查 jniLibs：名字/位置不对的话，别等几步编译都做完了才报。
  const nativeLibs = nativeLibraries(dir);
  const androidJar = join(t.jars, "android.jar");
  const say = (step) => { if (!quiet) note(`zc：${step}`); };

  // 1. 资源和清单 → base.apk，顺带生成 R.java
  say("编译资源（aapt2）");
  const compiled = join(buildDir, "compiled");
  mkdirSync(compiled, { recursive: true });
  const resources = walk(join(dir, "res"));
  const compiledZips = [];
  for (const entry of resources) {
    const out = join(compiled, entry.name.replace(/[\/]/g, "_") + ".zip");
    if (runners.aapt2(t, ["compile", "-o", out, entry.from]) !== 0) die("编译资源失败，看上面的输出。");
    compiledZips.push(out);
  }
  const gen = join(buildDir, "gen");
  mkdirSync(gen, { recursive: true });
  const baseApk = join(buildDir, "base.apk");
  if (runners.aapt2(t, [
    "link", "-o", baseApk, "--manifest", join(dir, "AndroidManifest.xml"), "-I", androidJar, "--java", gen,
    "--min-sdk-version", String(config.minSdk), "--target-sdk-version", String(config.targetSdk),
    "--version-code", String(config.versionCode), "--version-name", String(config.versionName),
    ...compiledZips,
  ]) !== 0) die("链接资源失败，看上面的输出（多半是清单或资源里的写法有问题）。");

  // 2. Java → class。源码是 src/ 下的全部 .java 加上生成的 R.java；libs/ 里的 jar 一起编。
  //    编译器是项目自己的 JDK（项目级依赖，第一次编译时自动下载）；android.jar 由 javacArgs 放进类路径。
  say("编译 Java（JDK）");
  const classes = join(buildDir, "classes");
  mkdirSync(classes, { recursive: true });
  const sources = [...walk(join(dir, "src"), "", (n) => n.endsWith(".java")), ...walk(gen, "", (n) => n.endsWith(".java"))];
  if (sources.length === 0) die("src/ 里没有 Java 源码。");
  const libs = walk(join(dir, "libs"), "", (n) => n.endsWith(".jar")).map((l) => l.from);
  // 源码可能很多，用参数文件传（javac 认 @文件）。
  const sourceList = join(buildDir, "sources.txt");
  writeFileSync(sourceList, `${sources.map((s) => s.from).join("\n")}\n`);
  const javac = javacArgs(["-d", classes, ...(libs.length ? ["-cp", libs.join(":")] : []), `@${sourceList}`], t);
  if (runners.jdk(t, "javac", javac) !== 0) die("编译 Java 失败，看上面的输出。");

  // 3. class → dex（d8 只收 jar 或单个 class，所以先把 class 打成 jar；libs/ 里的 jar 一起转）
  say("转成 dex（d8）");
  const classesJar = join(buildDir, "classes.jar");
  pack({ out: classesJar, addDir: [{ from: classes, include: (n) => n.endsWith(".class") }] });
  const dex = join(buildDir, "dex");
  mkdirSync(dex, { recursive: true });
  for (const old of readdirSync(dex)) if (/^classes\d*\.dex$/.test(old)) unlinkSync(join(dex, old));
  if (runners.art(t, "d8.jar", "com.android.tools.r8.D8", d8Args(["--min-api", String(config.minSdk), "--output", dex, classesJar, ...libs], t)) !== 0) {
    die("转 dex 失败，看上面的输出。");
  }

  // 4. 打包：以 base.apk 为底，加进 dex、assets/ 和 jniLibs 里的 native 库（放进 APK 的 lib/<架构>/）。
  //    .so 不压缩、按 16 KB 对齐——安卓直接从 APK 里映射，清单里不用写 extractNativeLibs（默认就不抽出来），
  //    用户自己的清单一个字也不改。
  say("打包");
  if (nativeLibs.length) say(`native 库 ${nativeLibs.length} 个（不压缩，16 KB 对齐）`);
  const dexFiles = readdirSync(dex).filter((n) => /^classes\d*\.dex$/.test(n)).sort();
  const unsigned = join(buildDir, "unsigned.apk");
  pack({
    out: unsigned,
    base: baseApk,
    drop: ["META-INF/*"],
    add: [...dexFiles.map((n) => ({ name: n, from: join(dex, n), compress: true })), ...nativeLibs],
    addDir: [{ from: join(dir, "assets"), prefix: "assets" }],
  });

  // 5. 签名
  say("签名（apksigner）");
  const output = join(buildDir, `${config.name}.apk`);
  if (runners.art(t, "apksigner.jar", "com.android.apksigner.ApkSignerTool", apksignerArgs(["sign", "--out", output, unsigned], t)) !== 0) {
    die("签名失败，看上面的输出。");
  }
  return output;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** 经引擎里那条桥（browser-bridge.mjs）请界面进程做事。只有界面进程能调系统的安装会话。 */
export function sendToUi(t, tool, args, timeoutMs = 60_000) {
  const bridge = readJson(t.statusFile)?.browserBridge;
  if (!bridge?.port) return Promise.reject(new ToolFailure("引擎没有在运行（读不到它的状态文件），没法请界面安装。", 127));
  return new Promise((resolve, reject) => {
    const id = `zc-${process.pid}-${Date.now()}`;
    const socket = createConnection({ host: "127.0.0.1", port: bridge.port });
    const finish = (error, value) => {
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    let sent = false;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, () => finish(new ToolFailure("等界面回应超时（60 秒）。涂鸦zcode 是不是没有开着？")));
    socket.on("error", (error) => finish(new ToolFailure(`连不上涂鸦zcode 的界面：${error.message}`, 127)));
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let newline; (newline = buffer.indexOf("\n")) !== -1;) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.kind === "welcome" && !sent) {
          sent = true;
          socket.write(`${JSON.stringify({ kind: "cmd", id, tool, args })}\n`);
        } else if (message.kind === "result" && message.id === id) {
          if (message.ok === true) finish(null, message.result ?? {});
          else finish(new ToolFailure(message.error?.message ?? "界面那边失败了", 1));
        }
      }
    });
    socket.on("connect", () => socket.write(`${JSON.stringify({ kind: "hello", role: "mcp", token: bridge.token })}\n`));
  });
}

const HELP = `zc —— 在这台手机上编安卓 App（涂鸦zcode 自带的工具；编译用这个项目自己的 JDK，第一次用时自动下载）

  zc init [目录] [--id 包名] [--name 应用名]   新建一个最小工程（纯 Java + XML 资源，用 zc build 编）
  zc init [目录] --gradle [--id 包名] [--name 应用名]
                                               新建一个 Kotlin + Compose 工程（用 gradle 编）
  zc build [目录]                              编出 APK，放在工程的 build/ 下（只对纯 Java 工程）
  zc install <apk> [--launch]                  安装（系统会弹确认框，要你自己点「安装」）
  zc install-status                            上一次安装的结果
  zc run [目录]                                编 + 装 + 装完打开（只对纯 Java 工程）
  zc key                                       这台手机的签名密钥（第一次用时自动生成）
  zc doctor                                    检查工具、安卓 SDK 骨架、aapt2、改道镜像、内存预算

单个的工具也能直接用：aapt2、d8、apksigner。javac 用项目 JDK 的那个（java-projects 技能里的 javac），
单独编安卓代码时记得把 android.jar 放进类路径：javac -cp "$ZCODE_BUILD_TOOLS_DIR/jars/android.jar" …
zc build 只能编纯 Java + XML 资源的 App；Kotlin、Compose、AndroidX 那种工程用 gradle（先 zc init --gradle）。`;

// ── zc doctor 的几项检查（1.6.5）──────────────────────────────────────────────
// 这几项查的都是「Gradle 能不能编」的前置条件；每一项失败时的消息都要能直接照着做。

/** JDK 目录 bin/ 里的 javac、jmod、jlink 必须是指向安装库目录启动器的链接（安卓插件直接执行它们）。 */
function checkJdkLinks(t, env) {
  const jdk = ensureJdk(env);
  if (!t.nativeDir) die("找不到安装库目录（ZCODE_NATIVE_DIR 没有设置）。", 127);
  const target = join(t.nativeDir, "libzcjava.so");
  if (!existsSync(target)) die(`安装库里没有 Java 的启动器：${target}`, 127);
  for (const tool of ["javac", "jmod", "jlink"]) {
    const link = join(jdk, "bin", tool);
    let current = null;
    try {
      current = lstatSync(link);
    } catch {
      current = null;
    }
    if (!current || !current.isSymbolicLink() || readlinkSync(link) !== target) {
      const now = !current ? "不存在" : current.isSymbolicLink() ? readlinkSync(link) : "普通文件（执行不了）";
      die(`${link} 不是指向启动器的链接（现在是 ${now}）：跑一次 java 或 gradle 会自动修好。`);
    }
  }
  return `${jdk}/bin`;
}

/** 安卓 SDK 骨架：拼好了、链接没断、三个 build-tools 目录该有的都在。 */
function checkSdk(dir, env) {
  const dep = depById("android-sdk");
  const platform = `platforms/android-${dep.layout.platform.api}`;
  const required = [`${platform}/build.prop`, `${platform}/source.properties`, `${platform}/core-for-system-modules.jar`];
  for (const version of dep.layout.buildTools) {
    required.push(`build-tools/${version}/source.properties`, `build-tools/${version}/core-lambda-stubs.jar`);
    for (const name of dep.layout.placeholders) required.push(`build-tools/${version}/${name}`);
  }
  const missing = required.filter((rel) => !existsSync(join(dir, rel)));
  if (missing.length > 0) die(`骨架里缺 ${missing.slice(0, 5).join("、")}${missing.length > 5 ? " 等" : ""}：zc_dep_install android-sdk --force 重拼一次。`);
  // 两个链接指向安装库目录，覆盖安装后会断：跟着链接看一下目标还在不在。
  const links = sdkLinkTargets(dep, env);
  for (const [rel, target] of Object.entries(links)) {
    const link = join(dir, rel);
    let current = null;
    try {
      current = lstatSync(link);
    } catch {
      current = null;
    }
    if (!current) die(`骨架里没有 ${rel}（应该是指向 ${target} 的链接）：zc_dep_install android-sdk --force 重拼一次。`);
    if (!existsSync(target)) die(`${rel} 指向的 ${target} 不见了（覆盖安装换了安装库目录？）：重启一次涂鸦zcode 会自动重指；还不行就把这个项目的依赖删掉重装。`);
    if (!current.isSymbolicLink()) die(`${rel} 不是链接（应该是指向 ${target} 的）：zc_dep_install android-sdk --force 重拼一次。`);
  }
  return `${dir}（aapt2 → ${links.aapt2}）`;
}

/** 改道镜像：引擎包里要有脚本；项目里那份是第一次跑 gradle 时放的（用户改过的保留他的）。 */
function checkMirrors(env) {
  const engineDir = env.ZCODE_ENGINE_DIR;
  if (!engineDir) die("找不到引擎目录（ZCODE_ENGINE_DIR 没有设置）：这里不是涂鸦zcode 里。", 127);
  const source = join(engineDir, "build-tools", "gradle-mirrors.gradle");
  if (!existsSync(source)) die(`引擎包里没有改道镜像的脚本：${source}（重装一次涂鸦zcode 试试）。`);
  const text = readFileSync(source, "utf8");
  for (const host of ["maven.aliyun.com/repository/google", "maven.aliyun.com/repository/public", "maven.aliyun.com/repository/gradle-plugin"]) {
    if (!text.includes(host)) die(`引擎包里的改道脚本少了 ${host}`);
  }
  const init = join(dirname(depsRoot({ env })), "gradle-home", "init.d", "zcode-mirrors.gradle");
  if (!existsSync(init)) return "还没放上（第一次跑 gradle 时自动放到这个项目的缓存里）";
  if (readFileSync(init, "utf8") === text) return `已放上：${init}`;
  return `项目里那份和引擎的不一样（改过的保留他的）：${init}`;
}

/** 内存预算：让启动器按 ZCODE_JAVA_XMX=auto 算一遍（规则只在 java.c 里，这里不重算）。 */
function checkBudget(t, runners) {
  const result = runners.budget(t);
  if (!(result.budget > 0)) return "读不到设备内存（只能在手机上算），启动器会按上限 1536MB 走";
  const used = result.used >= 0 ? `，App 后台已经用 ${result.used} MB` : "";
  return `给 Gradle 的堆会定成 ${result.heap} MB（总上限 ${result.budget} MB${used}）`;
}

async function zc(args, t, runners, env = process.env) {
  const [sub, ...rest] = args;
  /** 带值的选项（--id xxx）：取出来并从参数里拿掉。 */
  const takeFlag = (name) => {
    const index = rest.indexOf(name);
    if (index === -1) return undefined;
    const value = rest[index + 1];
    rest.splice(index, 2);
    return value;
  };
  const hasFlag = (name) => rest.includes(name);
  /** 不带 -- 的参数：子命令后面第一个是目录（或 APK 路径）。 */
  const positional = () => rest.filter((a) => !a.startsWith("--"));
  switch (sub) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      note(HELP);
      return 0;
    case "init": {
      const [dir = "."] = positional();
      const options = { id: takeFlag("--id"), name: takeFlag("--name"), force: hasFlag("--force") };
      if (hasFlag("--gradle")) {
        const result = scaffoldGradle(dir, options);
        note(`zc：已在 ${dir} 里建好 Kotlin + Compose 工程「${result.config.name}」，包名 ${result.config.id}。接下来：cd ${dir} && gradle assembleDebug`);
        return 0;
      }
      const result = scaffold(dir, options);
      note(`zc：已在 ${dir} 里建好工程「${result.config.name}」，包名 ${result.config.id}。接下来：zc build ${dir}`);
      return 0;
    }
    case "build": {
      const [dir = "."] = positional();
      note(`zc：编好了 → ${build(dir, t, runners)}`);
      return 0;
    }
    case "run":
    case "install": {
      let apk;
      if (sub === "run") apk = build(positional()[0] ?? ".", t, runners);
      else {
        apk = positional()[0];
        if (!apk) die("要安装哪个 APK？zc install <apk>", 2);
        if (!existsSync(apk)) die(`找不到 ${apk}`);
        apk = realpathSync(apk);
      }
      const launch = sub === "run" ? !hasFlag("--no-launch") : hasFlag("--launch");
      const result = await sendToUi(t, "install_apk", { path: apk, launch });
      if (result.status === "awaiting_user_confirmation") {
        note(`zc：已请求安装 ${apk}。请在手机上弹出的系统窗口里点「安装」${launch ? "，装完会自动打开" : ""}。之后可以用 zc install-status 查看结果。`);
        return 0;
      }
      if (result.status === "permission_required") {
        note(`zc：涂鸦zcode 还没有「安装应用」的权限，装不了。请到「设置 → 权限 → 安装自己编出来的 App」里打开（不做安卓开发的话不需要开）。`);
        return 3;
      }
      die(`zc：安装没成功：${result.message ?? "界面没有说明原因"}`);
      return 1;
    }
    case "install-status": {
      const state = readJson(t.installStateFile);
      if (!state) die("还没有安装过。", 1);
      process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
      return 0;
    }
    case "key": {
      const key = ensureSigningKey(t.signingDir);
      process.stdout.write(
        `${key.created ? "新生成" : "已存在"}的签名密钥：${key.key}\n证书指纹：${certificateFingerprint(readFileSync(key.cert))}\n` +
        "作用和安卓开发里的 debug.keystore 一样：让这台手机上编出来的 App 能覆盖安装自己，不能拿去发布。\n",
      );
      return 0;
    }
    case "doctor": {
      // SDK 那两项都要先确保骨架在，只拼一次（它是一项目级依赖，没装时几秒钟）。
      let sdkDir = null;
      const sdk = () => (sdkDir ??= ensureSdk(env));
      const checks = [
        ["aapt2", () => { if (runners.aapt2(t, ["version"]) !== 0) die("aapt2 跑不起来（退出码不是 0）"); }],
        ["javac（JDK）", () => { if (runners.jdk(t, "javac", ["-version"]) !== 0) die("javac 跑不起来（退出码不是 0）"); }],
        ["d8", () => { if (runners.art(t, "d8.jar", "com.android.tools.r8.D8", ["--version"]) !== 0) die("d8 跑不起来（退出码不是 0）"); }],
        ["apksigner", () => { if (runners.art(t, "apksigner.jar", "com.android.apksigner.ApkSignerTool", ["version"]) !== 0) die("apksigner 跑不起来（退出码不是 0）"); }],
        // 1.6.5 加的几项：Gradle 那条路要用，缺了就到「gradle 一起步就报错」那一步才发现。
        ["JDK 里的 javac / jmod / jlink", () => checkJdkLinks(t, env)],
        ["安卓 SDK 骨架", () => checkSdk(sdk(), env)],
        [
          "aapt2（骨架里的链接）",
          () => {
            const link = join(sdk(), "aapt2");
            if (runners.aapt2Link(t, link, ["version"]) !== 0) die(`${link} 跑不起来（它自己找不到依赖库？）`);
            return link;
          },
        ],
        ["Gradle 改道镜像", () => checkMirrors(env)],
        ["内存预算", () => checkBudget(t, runners)],
      ];
      let failed = 0;
      for (const [name, check] of checks) {
        try {
          const detail = check();
          note(typeof detail === "string" && detail ? `✓ ${name}：${detail}` : `✓ ${name}`);
        } catch (error) {
          failed++;
          note(`✗ ${name}：${error.message}`);
        }
      }
      note(`zc：工具目录 ${t.dir}\nzc：签名密钥目录 ${t.signingDir}\nzc：${failed === 0 ? "工具都在，能跑。" : `有 ${failed} 项不正常。`}`);
      return failed === 0 ? 0 : 1;
    }
    default:
      die(`zc 不认识「${sub}」。zc --help 看能用什么。`, 2);
      return 2;
  }
}

/** 命令分发。返回退出码。 */
export async function run(argv, { env = process.env, runners = realRunners } = {}) {
  const [command, ...args] = argv;
  const t = locate(env);
  switch (command) {
    case "aapt2":
      return runners.aapt2(t, args);
    case "javac": {
      // 单独用 javac 编安卓代码时也补上 android.jar 和默认值；javac 本体来自项目 JDK（第一次会先下载）。
      return runners.jdk(t, "javac", javacArgs(args, t));
    }
    case "d8":
      return runners.art(t, "d8.jar", "com.android.tools.r8.D8", d8Args(args, t));
    case "apksigner":
      return runners.art(t, "apksigner.jar", "com.android.apksigner.ApkSignerTool", apksignerArgs(args, t));
    case "zc":
      return zc(args, t, runners, env);
    default:
      die(`不认识的命令：${command}。可用：aapt2、javac、d8、apksigner、zc。`, 2);
      return 2;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await run(process.argv.slice(2));
  } catch (error) {
    note(`错误：${error.message}`);
    process.exitCode = error instanceof ToolFailure ? error.code : 1;
  }
}
