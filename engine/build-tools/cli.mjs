#!/usr/bin/env node
// 在这台手机上编安卓 App 的命令行——涂鸦zcode 自带的轻量工具链，不装 JDK。
//
// 模型那边的几个 shell 函数最后都落到这里（函数定义见 engine/build-tools.mjs）：
//     aapt2 compile -o out.zip res/values/strings.xml        （原生的 aapt2，在安装包的库目录里）
//     javac -d classes src/com/example/MainActivity.java     （ECJ，借系统自带的 Java 运行时跑）
//     d8 --min-api 24 --output dex classes.jar               （d8，同上）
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
//   ECJ / d8 / apksigner <ZCODE_BUILD_TOOLS_DIR>/jars/*.jar，用 /system/bin/app_process 跑（jar 必须只读，
//                        ANDROID_DATA 要指到 App 自己的可写目录，见 docs/04「不装 JDK 的轻量工具链」）
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pack, walk } from "./apkzip.mjs";
import { scaffold } from "./scaffold.mjs";
import { certificateFingerprint, ensureSigningKey } from "./signing-key.mjs";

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
  // 借系统运行时跑的那几个工具（ECJ、d8、apksigner）报错时走的是安卓的「未捕获异常」处理：错误信息打印完，进程就被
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
};

// ── javac → ECJ：把 javac 的参数翻译成 ECJ 的 ────────────────────────────────

/**
 * javac 和 ECJ 的参数大部分同名。不一样的几处：
 *   安卓的 android.jar 里没有 LambdaMetafactory，ECJ 编 lambda 时要能看到它，所以引导类路径里补一个只有签名的占位 jar；
 *   --release、-J、-h、-Xlint 这些 ECJ 没有（或含义不同），丢掉；
 *   默认按 Java 8 编、UTF-8、不做注解处理。
 * 返回 { args } 或者 { version: true }（问版本）。
 */
export function javacToEcj(args, t) {
  const stub = join(t.jars, "lambda-stub.jar");
  // 用户的参数保持原来的顺序（有些带值的选项是原样透传的，打乱顺序值就和选项对不上了）；默认的放在最前面，
  // 用户给了同名选项时以用户的为准（ECJ 认最后一次出现的）。
  const user = [];
  let hasSource = false, hasTarget = false, hasEncoding = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const value = () => {
      if (i + 1 >= args.length) die(`javac：${a} 后面少了一个值`);
      return args[++i];
    };
    if (a === "-version" || a === "--version") return { version: true };
    if (a === "-help" || a === "--help" || a === "-?") return { args: ["-help"] };
    if (a === "-bootclasspath" || a === "--boot-class-path") user.push("-bootclasspath", `${value()}:${stub}`);
    else if (a === "-source" || a === "--source") { user.push("-source", value()); hasSource = true; }
    else if (a === "-target" || a === "--target") { user.push("-target", value()); hasTarget = true; }
    else if (a === "-encoding" || a === "--encoding") { user.push("-encoding", value()); hasEncoding = true; }
    else if (a === "-cp" || a === "-classpath" || a === "--class-path") user.push("-cp", value());
    else if (a === "-release" || a === "--release") value(); // ECJ 3.18 没有 --release，按 -source/-target 来
    else if (a.startsWith("-J")) continue; // 给 JVM 的参数（-J-Xmx…）：这里没有 JVM，忽略
    else if (a === "-h") value(); // 生成 JNI 头文件的目录：ECJ 做不了，忽略
    else if (a === "-Xlint" || a.startsWith("-Xlint:") || a === "-X" || a === "-Werror") continue; // 警告开关各不相同
    else user.push(a);
  }
  const out = [];
  if (!hasSource) out.push("-source", "1.8");
  if (!hasTarget) out.push("-target", "1.8");
  if (!hasEncoding) out.push("-encoding", "UTF-8");
  out.push("-proc:none");
  if (!user.includes("-bootclasspath")) out.push("-bootclasspath", `${join(t.jars, "android.jar")}:${stub}`);
  return { args: [...out, ...user] };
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

/** 编译：资源 → Java → dex → 打包 → 签名。返回 APK 的路径。 */
export function build(dir, t, runners = realRunners, { quiet = false } = {}) {
  const config = readProject(dir);
  const buildDir = join(dir, "build");
  mkdirSync(buildDir, { recursive: true });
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
  say("编译 Java（ECJ）");
  const classes = join(buildDir, "classes");
  mkdirSync(classes, { recursive: true });
  const sources = [...walk(join(dir, "src"), "", (n) => n.endsWith(".java")), ...walk(gen, "", (n) => n.endsWith(".java"))];
  if (sources.length === 0) die("src/ 里没有 Java 源码。");
  const libs = walk(join(dir, "libs"), "", (n) => n.endsWith(".jar")).map((l) => l.from);
  // 源码可能很多，用参数文件传（ECJ 认 @文件）。
  const sourceList = join(buildDir, "sources.txt");
  writeFileSync(sourceList, `${sources.map((s) => s.from).join("\n")}\n`);
  const javac = javacToEcj(["-d", classes, ...(libs.length ? ["-cp", libs.join(":")] : []), `@${sourceList}`], t);
  if (runners.art(t, "ecj.jar", "org.eclipse.jdt.internal.compiler.batch.Main", javac.args) !== 0) die("编译 Java 失败，看上面的输出。");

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

  // 4. 打包：以 base.apk 为底，加进 dex 和 assets/
  say("打包");
  const dexFiles = readdirSync(dex).filter((n) => /^classes\d*\.dex$/.test(n)).sort();
  const unsigned = join(buildDir, "unsigned.apk");
  pack({
    out: unsigned,
    base: baseApk,
    drop: ["META-INF/*"],
    add: dexFiles.map((n) => ({ name: n, from: join(dex, n), compress: true })),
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

const HELP = `zc —— 在这台手机上编安卓 App（涂鸦zcode 自带的工具，不装 JDK）

  zc init [目录] [--id 包名] [--name 应用名]   新建一个最小工程
  zc build [目录]                              编出 APK，放在工程的 build/ 下
  zc install <apk> [--launch]                  安装（系统会弹确认框，要你自己点「安装」）
  zc install-status                            上一次安装的结果
  zc run [目录]                                编 + 装 + 装完打开
  zc key                                       这台手机的签名密钥（第一次用时自动生成）
  zc doctor                                    检查工具都在不在、能不能跑

单个的工具也能直接用：aapt2、javac（背后是 ECJ，只支持到 Java 8 的写法）、d8、apksigner。
只能编纯 Java + XML 资源的 App；Kotlin、Compose、Gradle 工程、带资源的第三方库（AndroidX）不行。`;

async function zc(args, t, runners) {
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
      const result = scaffold(dir, { id: takeFlag("--id"), name: takeFlag("--name"), force: hasFlag("--force") });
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
      const checks = [
        ["aapt2", () => runners.aapt2(t, ["version"])],
        ["javac（ECJ）", () => runners.art(t, "ecj.jar", "org.eclipse.jdt.internal.compiler.batch.Main", ["-v"])],
        ["d8", () => runners.art(t, "d8.jar", "com.android.tools.r8.D8", ["--version"])],
        ["apksigner", () => runners.art(t, "apksigner.jar", "com.android.apksigner.ApkSignerTool", ["version"])],
      ];
      let failed = 0;
      for (const [name, check] of checks) {
        try {
          if (check() !== 0) failed++;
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
      const ecj = javacToEcj(args, t);
      return runners.art(t, "ecj.jar", "org.eclipse.jdt.internal.compiler.batch.Main", ecj.args ?? ["-v"]);
    }
    case "d8":
      return runners.art(t, "d8.jar", "com.android.tools.r8.D8", d8Args(args, t));
    case "apksigner":
      return runners.art(t, "apksigner.jar", "com.android.apksigner.ApkSignerTool", apksignerArgs(args, t));
    case "zc":
      return zc(args, t, runners);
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
