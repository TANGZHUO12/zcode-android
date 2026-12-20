'use strict'
// 原生护栏的规则文件（tools/native/guard.c，编成 libzcguard.so）。
//
// 原生护栏不在自己的代码里写「哪里能写、哪里只许读」：引擎每次启动时，用 file-guard.cjs 里**同一个**判定函数
// （createGuard）算出那几组目录，写到这里来的 files/run/guard-rules.json，原生那一层只读它。
// 这样两层永远一致：规则只在 file-guard.cjs 里改一处。
//
// 这个文件放在 files/run/ 里：那是 App 目录里受保护的位置，模型那边的进程只许读、改不了。
// 文件访问范围是引擎启动时定下的（换了要重启引擎），所以每次启动写一遍就够。
//
//   writeGuardRules({ env, engineDir, log })  → 规则文件的路径；算不出来时 null（原生那一层就不判文件访问，
//                                                只做命令底线和系统调用底线，日志里会说明）。
//
// 1.7.x 加的多套 glibc：清单条目的可选字段 glibc 写进 cliPolicy.tools.<名字>.glibc；没写这个字段的工具不写
// 这一项（规则文件对老工具一个字节不变）。合法编号只有 GLIBC_SET_IDS 里的那些（和 tools/native/cli-policy.h 的表
// 是同一组，测试钉着两边一样）；值不认识的在这里直接抛错——清单写错了要在电脑上就炸，不要带到手机上变成启动器
// 里一个「不认识」。每个用到的套写一项 glibc<编号>Dir（窄权限按工具自己的 glibc 一项选哪套只读目录）。
//
// 1.7.x 加的目录级路径重定向：清单条目的可选字段 redirect（对象：系统路径前缀 -> 工具目录或家目录里的路径），
// 写进 cliPolicy.tools.<名字>.redirect；{tool} / {home} 展开成真实路径；没写这个字段的工具不写这一项。
// 最多 4 对；键必须是以 / 开头、不以 / 结尾的绝对路径；值展开后必须落在工具目录或家目录的真实路径下面。
// 写错的清单直接抛错（和 glibc 字段一个规矩），不带进规则文件。
const fs = require("node:fs");
const path = require("node:path");

/** 已知的 glibc 套编号（和 tools/native/cli-policy.h 的 zc_cli_glibc_set_ids 是同一组）。 */
const GLIBC_SET_IDS = ["241"];

/** cc 用的 glibc 头套编号：2.31 是原来那套（engine/glibc + libld231.so，不在 GLIBC_SET_IDS 里），再加上表里的每一套。 */
const CC_HEADER_SET_IDS = [...new Set(["231", ...GLIBC_SET_IDS])];

/** 清单本身写错了（比如 glibc 字段不认识）：writeGuardRules 要把它抛出去，不能当成「规则文件算不出来」吞掉。 */
class CatalogError extends Error {}

/**
 * 安装器新加的那几个可选字段的校验（engine/cli/install.mjs）：规则文件和安装器用同一个函数。
 * **用到时才加载**：这份文件还被终端网关、Go 运行器和不少测试单独拷到别的目录里用（旁边没有 cli/），加载期去引用安装器
 * 会让它们整个起不来（2026-12-18 全量离线测试抓到的）。加载不到就返回一个什么都不校验的函数——安装器自己装的时候照样校验。
 */
function catalogFieldsValidator() {
  try {
    return require("./cli/install.mjs").validateCatalogEntryFields;
  } catch {
    return () => {};
  }
}

/**
 * 外置工具调内置命令（zc-tool builtin，1.7.4）的规则表（engine/cli/builtin-tools.mjs）。
 * **用到时才加载**：这份文件会被 tools/test-go-tools.mjs 等单独拷到别处用（旁边没有 cli/），
 * 加载不到就返回 null（cliPolicy.builtin 写成空对象，原生入口失败关闭 126），不能把整个生成器弄崩。
 */
function builtinToolsModule() {
  try {
    return require("./cli/builtin-tools.mjs");
  } catch {
    return null;
  }
}

/**
 * 借别的工具启动的工具（清单字段 launch，1.7.4）的启动补参：写进规则文件 cliPolicy.runtimeLaunch.<名字>，
 * 统一入口 zc-tool run 的短写法按它补齐 JVM 参数、类路径、主类、默认参数和 locale。
 * 这里是 engine/cli/jdk-launch.mjs 和 engine/cli/runtime-launch.mjs 的 CommonJS 副本（那两个是 .mjs，不能 require）：
 * 规则文件是单一来源，入口只读它；tools/test-cli.mjs 把两边算出来的结果逐项钉着一样，改一边要改另一边。
 */
const RUNTIME_TMP_SUBDIR = "tmp";
const RUNTIME_LOCALE = "C.UTF-8";
const RUNTIME_DEFAULT_XMX = "-Xmx1024m";

function runtimeLaunchExpand(value, { tool, home }) {
  return String(value).replaceAll("{tool}", tool).replaceAll("{home}", home);
}

function runtimeLaunchHeapFlag(heap) {
  return typeof heap === "string" && heap.length > 0 ? `-Xmx${heap}` : RUNTIME_DEFAULT_XMX;
}

/** jdkLaunchArgs（通用参数，末尾 -Xmx<heap>）+ launch.jvm（展开 {tool} / {home}）。 */
function runtimeLaunchJvmArgs(entry, { tool, home }) {
  const launchJvm = Array.isArray(entry?.launch?.jvm) ? entry.launch.jvm : [];
  return [
    `-Djava.io.tmpdir=${path.join(home, RUNTIME_TMP_SUBDIR)}`,
    "-Djava.awt.headless=true",
    "-Dfile.encoding=UTF-8",
    "-Dsun.jnu.encoding=UTF-8",
    "-Dstdout.encoding=UTF-8",
    "-Dstderr.encoding=UTF-8",
    "-Djdk.lang.Process.launchMechanism=fork",
    runtimeLaunchHeapFlag(entry.heap),
    ...launchJvm.map((arg) => runtimeLaunchExpand(arg, { tool, home })),
  ];
}

/** launchClasspath：<工具目录>/<各项> 用冒号连；没写返回空串。 */
function runtimeLaunchClasspath(entry, { tool }) {
  const value = entry?.launch?.classpath;
  if (typeof value !== "string" || value.length === 0) return "";
  const parts = value.split(":").filter((part) => part.length > 0);
  if (parts.length === 0) return "";
  return parts.map((part) => path.join(tool, part)).join(":");
}

/** 只借 file-guard.cjs 的判定函数，不把护栏装进这个进程（服务端自己不受限）。 */
function borrowRuleFunction(engineDir, env) {
  const modulePath = path.join(engineDir, "file-guard.cjs");
  let resolved;
  try {
    resolved = require.resolve(modulePath);
  } catch {
    return undefined;
  }
  const loaded = require.cache[resolved];
  if (loaded) return loaded.exports && typeof loaded.exports.create === "function" ? loaded.exports.create : undefined;
  // 已经装进这个进程了（比如 NODE_OPTIONS 预载了护栏的模型命令、终端里起的 Node）：直接从装好的那份上拿，
  // 它带着判定函数。没装过的才往下走：file-guard.cjs 只在「只导出判定函数」的标记（ZCODE_P26_FILE_GUARD_DRY）下不包装东西，
  // 别的时候一加载就把护栏装进本进程（服务端自己不能受那个限制）。
  // 所以借的时候临时打上这个标记，借完撤掉：它只影响这一次 require。
  const previous = process.env.ZCODE_P26_FILE_GUARD_DRY;
  process.env.ZCODE_P26_FILE_GUARD_DRY = "1";
  try {
    const loadedModule = require(resolved);
    return loadedModule && typeof loadedModule.create === "function" ? loadedModule.create : undefined;
  } finally {
    if (previous === undefined) delete process.env.ZCODE_P26_FILE_GUARD_DRY;
    else process.env.ZCODE_P26_FILE_GUARD_DRY = previous;
  }
}

/**
 * 清单的 env 里不许出现的变量名（1.7.0）：这些是启动器自己拥有的——护栏和加载器那一组（LD_*、GCONV_PATH、LOCPATH）、
 * 启动器给工具定的位置和路径（PATH、HOME、TMPDIR、PWD）、启动器和护栏自己的变量族（ZCODE_*、ZC_*、XDG_*）、
 * 证书（SSL_CERT_*、REQUESTS_CA_BUNDLE、CURL_CA_BUNDLE）、Python / pip / pub / Node 的行为开关（PYTHON*、PYTHONDONTWRITEBYTECODE、
 * PIP_*、PUB_HOSTED_URL、NODE_OPTIONS、NODE_EXTRA_CA_CERTS）。它们的值只由启动器（tools/native/ldlaunch.c）按自己的算法定；
 * 清单里写了也不写进规则文件，启动器解析到也丢掉。名单和启动器的 env_name_forbidden 是同一组，
 * tools/test-cli.mjs、tools/test-native-guard.cjs 两边钉着。按名字整段比、区分大小写；
 * 名字正好就是前缀本身（"LD_"、"PYTHON"）也算。允许的是 LC_ALL / LANG / R_* / FONTCONFIG_PATH 这类只管工具自己的。
 */
const ENV_FORBIDDEN_EXACT = new Set([
  "GCONV_PATH", "LOCPATH", "PATH", "HOME", "TMPDIR", "PWD",
  "PYTHONDONTWRITEBYTECODE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
  // glibc 自己的三个：GLIBC_TUNABLES 改运行库的行为，NLSPATH / HOSTALIASES 让它去指定的地方读文件。
  "PUB_HOSTED_URL", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "GLIBC_TUNABLES", "NLSPATH", "HOSTALIASES",
  // 1.7.5：这些变量由启动器按 depsEnv 设死，清单静态 env 不许再写（depsEnv 走独立白名单，不经过这里）。
  "R_LIBS_USER", "PUB_CACHE", "NUGET_PACKAGES", "NUGET_HTTP_CACHE_PATH", "COMPOSER_CACHE_DIR",
  "GRADLE_USER_HOME", "MAVEN_OPTS", "ANDROID_USER_HOME",
  "TEXMFROOT", "TEXMFDIST", "TEXMF", "TEXMFVAR", "TEXFORMATS", "TEXMFCNF", "FONTCONFIG_FILE",
]);
const ENV_FORBIDDEN_FAMILIES = ["LD_", "ZCODE_", "ZC_", "XDG_", "PYTHON", "PIP_", "SSL_CERT_"];

function envNameForbidden(name) {
  return ENV_FORBIDDEN_EXACT.has(name) || ENV_FORBIDDEN_FAMILIES.some((prefix) => name.startsWith(prefix));
}

function writeGuardRules({ env = process.env, engineDir = env.ZCODE_ENGINE_DIR || __dirname, log = () => {} } = {}) {
  const appDir = env.ZCODE_P26_APP_DIR;
  if (!appDir) {
    log("native guard: no app dir in the environment; file access will not be judged by the native layer");
    return null;
  }
  const file = path.join(appDir, "files", "run", "guard-rules.json");
  try {
    const create = borrowRuleFunction(engineDir, env);
    if (!create) {
      log("native guard: file-guard.cjs did not provide its rule function; file access will not be judged by the native layer");
      return null;
    }
    const scope = env.ZCODE_P26_FILE_SCOPE || "downloads";
    const rules = create({ scope, appDir, env });
    // 「整个存储」那一档引擎护栏不限制范围（只装命令底线）；原生那一层照旧：整个文件系统都算可写的。
    // /dev 放进可写的范围：引擎护栏对 /dev 也是这样（null、urandom、ptmx 这些谁都要用）。
    // 受保护目录里「连读都不许」的那几处（2026-12-12 补）：偏好（令牌、API Key）、数据库、无线调试的私钥、
    // 签名密钥、证书清单。名单由 file-guard.cjs 的 SECRET_ROOTS 给出——规则只有一个来源，Node 那一层
    // （文件护栏的读）和原生那一层（LD_PRELOAD 进子进程）用同一份。
    // 路径要写成「解析后的真实路径」：安卓上 /data/user/0/<包名> 是指向 /data/data/<包名> 的链接，
    // 原生那一层判定时用的是解析过的路径；两边写法不一致就永远匹配不上（2026-12-12 第一次加 secret 时踩到：
    // 规则里写的是 /data/user/0，判断时是 /data/data，结果 lxml 照样读到了 shared_prefs 里的密钥）。
    // 解析后的真实路径。还不存在的目录（规则刚写、东西还没装）按原样比：rules.appDir 自己已经是解析过的。
    const resolved = (root, ...parts) => {
      const full = parts.length ? path.join(root, ...parts) : root;
      try {
        return fs.realpathSync(full);
      } catch {
        return full;
      }
    };
    const underPath = (target, root) => target === root || target.startsWith(`${root}/`);
    // 外置工具 cc（1.7.4）用的头目录：设备上引擎目录里会有 glibc-include/<套>（保留 aarch64-linux-gnu 那一层）和 cli/r-include。
    // 目录现在可能还没解压：resolved 遇到不存在的目录原样返回、不抛错；规则照写，cc 动作运行时再报缺头。
    const engineRoot = resolved(engineDir);
    const glibcIncludeRoot = resolved(engineRoot, "glibc-include");
    const rIncludeRoot = resolved(engineRoot, "cli", "r-include");
    const glibcIncludes = {};
    for (const id of CC_HEADER_SET_IDS) {
      const root = resolved(glibcIncludeRoot, id);
      glibcIncludes[id] = { root, multiarch: resolved(root, "aarch64-linux-gnu") };
    }
    const ccTargets = {};
    const secret = rules.secretRoots.map(root => resolved(root));
    // 外置 CLI 工具的窄权限（1.6.7）：glibc 版护栏（只跑在启动器拉起来的外置工具里）加载这份规则之后，
    // 按 cliPolicy 把读写范围原地收窄——当前工作区、工具自己的家、本项目依赖目录里属于它的那一块；其余一律拒绝。
    // 每个工具启动前要预留多少内存（固定值 memoryMb，或按设备总内存的百分比 memoryPercent）、项目依赖子目录（deps）、
    // 要不要把 PYTHONUSERBASE 指过去（userBase），都来自 CLI 的清单（engine/cli/state.mjs），这里不另抄一份。
    const { CATALOG } = require("./cli/state.mjs");
    const validateCatalogFields = catalogFieldsValidator();
    const tools = {};
    const runtimeLaunch = {};
    for (const entry of CATALOG) {
      // 清单预检放在最前面：depsEnv/readDeps/xdgDeps/rssLimitPercent 等写错时，规则文件不能写一半。
      validateCatalogFields(entry, (message) => new CatalogError(message));
      const item = entry.memoryPercent ? { memoryPercent: entry.memoryPercent } : { memoryMb: entry.memoryMb };
      if (entry.depsSubdir) item.deps = entry.depsSubdir;
      if (entry.depsEnv !== undefined) item.depsEnv = entry.depsEnv;
      if (entry.xdgDeps === true) item.xdgDeps = true;
      if (Array.isArray(entry.readDeps) && entry.readDeps.length) item.readDeps = entry.readDeps;
      if (Array.isArray(entry.readAppDirs) && entry.readAppDirs.length) item.readAppDirs = entry.readAppDirs;
      if (Number.isInteger(entry.rssLimitPercent)) item.rssLimitPercent = entry.rssLimitPercent;
      if (entry.userBase) item.userBase = true;
      // 1.6.8：会编译的工具（builds）——启动器放行「当前工作区里编出来的程序」；passthrough 是嵌套启动时原样传给
      // 子进程的环境变量前缀（cargo 给 rustc / build script 的那些）。两项都只是启动器的行为，护栏的判定规则不变。
      if (entry.builds) item.builds = true;
      if (Array.isArray(entry.passthrough) && entry.passthrough.length) item.passthrough = entry.passthrough;
      // 1.6.9：清单里钉死的 pub 源（外置 Dart 的 PUB_HOSTED_URL）——启动器按它设死，模型和工具自己都改不了。
      // 只写 https 的地址；别的写法不写进规则文件（启动器那一侧也只认 https，两边一个规矩）。
      if (typeof entry.pubHosted === "string" && /^https:\/\/[^\s]+$/.test(entry.pubHosted)) item.pubHosted = entry.pubHosted;
      // 1.7.0：清单里按工具钉死的环境变量（env：名字 -> 值；外置 R 的 R_HOME / R_SHARE_DIR / R_LIBS_SITE / R_LIBS_USER /
      // FONTCONFIG_PATH / LC_ALL）。启动器按它 setenv 并读回来核对，模型和工具都改不了。
      // 值里的 {tool} / {home} 展开成这个工具的目录和家（解析后的真实路径；和安装器展开附件模板用的是同一个约定）。
      // 名字或值不合规矩的整条丢掉（宁可不设）；**启动器自己拥有的变量名不许出现**（envNameForbidden：护栏、加载器、
      // 给工具定的位置、启动器自己的变量族、证书、Python / Node 的行为开关）——这里不写进规则文件，启动器解析到也丢掉。
      // 理由：env 的值只来自清单，但名单能防以后有人手滑用清单去覆盖启动器的护栏设置。
      // 启动器最多认 8 条，这里也只写前 8 条（名单只算写进去的）。
      if (entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)) {
        const toolDir = resolved(rules.appDir, "files", "cli", entry.name);
        const toolHome = resolved(rules.appDir, "files", "cli-home", entry.name);
        const env = {};
        for (const [key, value] of Object.entries(entry.env)) {
          if (Object.keys(env).length >= 8) break;
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key.length > 63) continue;
          if (envNameForbidden(key)) continue;
          if (typeof value !== "string" || value.length === 0 || value.length > 511) continue;
          if (/[\u0000-\u001f\u007f]/.test(value)) continue;
          env[key] = value.replaceAll("{tool}", toolDir).replaceAll("{home}", toolHome);
        }
        if (Object.keys(env).length) item.env = env;
      }
      // 多套 glibc：可选字段 glibc，只认表里的编号；不写的工具不写这一项。
      if (entry.glibc !== undefined) {
        if (typeof entry.glibc !== "string" || !GLIBC_SET_IDS.includes(entry.glibc)) {
          throw new CatalogError(`清单里「${entry.name}」的 glibc 只能是 ${GLIBC_SET_IDS.map((id) => `"${id}"`).join(" / ")}，现在是 ${JSON.stringify(entry.glibc)}`);
        }
        item.glibc = entry.glibc;
      }
      // 1.7.2：selfExe（可选，只能是布尔）。为 true 时启动器给这个工具设 ZC_SELF_EXE=<程序自己的路径>，垫片据此如实回答
      // /proc/self/exe（微软官方的 dotnet 一启动就要查，查到的是加载器就直接退出）。不写或 false 的工具不写这一项，行为不变。
      if (entry.selfExe !== undefined) {
        if (typeof entry.selfExe !== "boolean") {
          throw new CatalogError(`清单里「${entry.name}」的 selfExe 只能是 true / false，现在是 ${JSON.stringify(entry.selfExe)}`);
        }
        if (entry.selfExe) item.selfExe = true;
      }
      // 1.7.4：passwd（可选，只能是布尔）。为 true 时启动器给这个工具设 ZC_PASSWD=<用户名>:<家>:<shell>，垫片据此
      // 如实回答 getpwuid / getpwnam（安卓没有 /etc/passwd，ssh 一启动 getpwuid 拿不到用户就 exit(255)）。
      // 家就是这个工具的家（ZCODE_CLI_HOME，解析后的真实路径）。不写或 false 的工具不写这一项，行为不变。
      if (entry.passwd !== undefined) {
        if (typeof entry.passwd !== "boolean") {
          throw new CatalogError(`清单里「${entry.name}」的 passwd 只能是 true / false，现在是 ${JSON.stringify(entry.passwd)}`);
        }
        if (entry.passwd) item.passwd = true;
      }
      // 1.7.2：systemTimezone（可选，只能是布尔）。为 true 时启动器读设备的时区，给工具设 TZ，并把引擎目录里共用的时区库
      // （engine/zoneinfo，下面的 zoneinfoDir）交给它（TZDIR / PYTHONTZPATH）；窄权限给这一个工具放行那个目录（只读）。
      // 不写或 false 的工具不写这一项，环境、只读名单、规则文件对它们一个字节不变。
      if (entry.systemTimezone !== undefined) {
        if (typeof entry.systemTimezone !== "boolean") {
          throw new CatalogError(`清单里「${entry.name}」的 systemTimezone 只能是 true / false，现在是 ${JSON.stringify(entry.systemTimezone)}`);
        }
        if (entry.systemTimezone) item.systemTimezone = true;
      }
      // 1.7.4：runtime（可选，只能是清单里另一个 glibc 工具的名字）。有的工具自己不带可执行文件，借另一个工具的程序跑
      // （SQLLine（外置）只有几个 jar，靠外置 JDK 的 bin/java 启动）。启动器据此允许程序在运行时工具的目录里、用它的 lib 和 locale，
      // 窄权限（tools/native/cli-policy.h）把运行时工具的目录放进这个工具的只读名单。不写的工具不写这一项，行为不变。
      if (entry.runtime !== undefined) {
        if (typeof entry.runtime !== "string" || !/^[A-Za-z0-9_-]{1,63}$/.test(entry.runtime)) {
          throw new CatalogError(`清单里「${entry.name}」的 runtime 只能是一个工具名（字母、数字、下划线、短横线），现在是 ${JSON.stringify(entry.runtime)}`);
        }
        if (entry.runtime === entry.name) throw new CatalogError(`清单里「${entry.name}」的 runtime 不能是它自己`);
        const host = CATALOG.find((other) => other.name === entry.runtime);
        if (!host || host.kind !== "glibc") {
          throw new CatalogError(`清单里「${entry.name}」的 runtime「${entry.runtime}」不是清单里的 glibc 工具`);
        }
        // 两边用的 glibc 必须是同一套：程序是运行时工具的，启动器和护栏却按这个工具自己的条目选套，对不上就会拿另一套运行库去跑它。
        if ((entry.glibc ?? "") !== (host.glibc ?? "")) {
          throw new CatalogError(`清单里「${entry.name}」和它的运行时「${entry.runtime}」用的 glibc 不是同一套`);
        }
        item.runtime = entry.runtime;
      }
      // 1.7.4：借别的工具启动的工具（launch：SQLLine 借外置 JDK 的 bin/java）——入口 zc-tool run 短写法要补的参数。
      // cliPolicy.runtimeLaunch.<名字>，和 tools / cc / builtin 平级；**键名不能叫 tools**（原因同下面 cc / builtin）。
      // jvm 是 jdk-launch.mjs 的通用参数（{home}/tmp、-Xmx<heap> 等）+ launch.jvm 展开后的；classpath / main / defaults
      // 来自清单的 launch；locale 给入口设 LC_ALL。值里的花括号、控制字符和超长项直接抛 CatalogError
      // （原生解析器（tools/native/zctool.c）数花括号时不看字符串里的转义，超长会被它的定长缓冲截断）。
      if (entry.launch !== undefined) {
        const launch = entry.launch;
        const label = `清单里「${entry.name}」的 launch`;
        if (!launch || typeof launch !== "object" || Array.isArray(launch)) throw new CatalogError(`${label} 必须是一个对象`);
        if (typeof launch.main !== "string" || launch.main.length === 0) throw new CatalogError(`${label}.main 必须是非空字符串`);
        const pythonLaunch = launch.mode === "python";
        if (!pythonLaunch && (typeof launch.classpath !== "string" || launch.classpath.length === 0)) throw new CatalogError(`${label}.classpath 必须是非空字符串`);
        if (pythonLaunch && (!Array.isArray(launch.args) || launch.args.some((item) => typeof item !== "string"))) {
          throw new CatalogError(`${label}.args 必须是字符串数组`);
        }
        if (launch.jvm !== undefined && (!Array.isArray(launch.jvm) || launch.jvm.some((item) => typeof item !== "string"))) {
          throw new CatalogError(`${label}.jvm 必须是字符串数组`);
        }
        const defaults = launch.defaults === undefined ? [] : launch.defaults;
        if (!Array.isArray(defaults)) throw new CatalogError(`${label}.defaults 必须是数组`);
        for (const pair of defaults) {
          if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") {
            throw new CatalogError(`${label}.defaults 每一项必须是 [名字, 值] 两个字符串`);
          }
        }
        const toolDir = resolved(rules.appDir, "files", "cli", entry.name);
        const toolHome = resolved(rules.appDir, "files", "cli-home", entry.name);
        const launchInfo = {
          // Python 模式复用 jvm 这一栏装解释器的固定参数（如 -I），不生成任何 -D/-Xmx；主线只改这里一份定义。
          jvm: pythonLaunch
            ? launch.args.map((arg) => runtimeLaunchExpand(arg, { tool: toolDir, home: toolHome }))
            : runtimeLaunchJvmArgs(entry, { tool: toolDir, home: toolHome }),
          classpath: pythonLaunch ? "" : runtimeLaunchClasspath(entry, { tool: toolDir }),
          main: pythonLaunch ? resolved(toolDir, launch.main) : launch.main,
          defaults: defaults.map(([name, value]) => [name, value]),
          locale: RUNTIME_LOCALE,
        };
        const checkText = (field, text, maxBytes) => {
          if (typeof text !== "string" || text.length === 0) throw new CatalogError(`runtimeLaunch「${entry.name}」的 ${field} 不能是空的`);
          if (/[\u0000-\u001f\u007f{}]/.test(text)) {
            throw new CatalogError(`runtimeLaunch「${entry.name}」的 ${field} 不能有控制字符或花括号：${JSON.stringify(text)}`);
          }
          if (Buffer.byteLength(text, "utf8") >= maxBytes) {
            throw new CatalogError(`runtimeLaunch「${entry.name}」的 ${field} 太长（${Buffer.byteLength(text, "utf8")} 字节，上限 ${maxBytes - 1}）`);
          }
        };
        for (const arg of launchInfo.jvm) checkText("jvm 项", arg, 1024);
        if (!pythonLaunch) checkText("classpath", launchInfo.classpath, 8192);
        checkText("main", launchInfo.main, 512);
        checkText("locale", launchInfo.locale, 64);
        for (const [name, value] of launchInfo.defaults) {
          checkText("defaults 名字", name, 128);
          checkText("defaults 值", value, 512);
          checkText("defaults 参数", `--${name}=${value}`, 644);
        }
        runtimeLaunch[entry.name] = launchInfo;
      }
      // 1.7.x：目录级路径重定向（redirect：系统路径前缀 -> 工具目录/家目录里的路径；例如 PHP 的 /usr/share/zoneinfo）。
      // 最多 4 对；键必须是以 / 开头、不以 / 结尾的绝对路径，不含控制字符和分隔符（| ; 用来拼 ZC_PATH_REDIRECT）；
      // 值展开 {tool} / {home} 后必须在工具目录或家目录的真实路径下面（路径段边界，且不许有 ..）。写错直接抛错。
      if (entry.redirect !== undefined) {
        if (!entry.redirect || typeof entry.redirect !== "object" || Array.isArray(entry.redirect)) {
          throw new CatalogError(`清单里「${entry.name}」的 redirect 必须是一个对象`);
        }
        const pairs = Object.entries(entry.redirect);
        if (pairs.length > 4) throw new CatalogError(`清单里「${entry.name}」的 redirect 最多 4 对，现在是 ${pairs.length} 对`);
        const toolDir = resolved(rules.appDir, "files", "cli", entry.name);
        const toolHome = resolved(rules.appDir, "files", "cli-home", entry.name);
        const under = (target, root) => target === root || target.startsWith(`${root}/`);
        const redirect = {};
        for (const [key, value] of pairs) {
          if (typeof key !== "string" || key.length < 2 || !key.startsWith("/") || key.endsWith("/") || /[\u0000-\u001f\u007f|;]/.test(key)) {
            throw new CatalogError(`清单里「${entry.name}」的 redirect 前缀不合规矩：${JSON.stringify(key)}`);
          }
          if (typeof value !== "string" || value.length === 0 || /[\u0000-\u001f\u007f|;]/.test(value)) {
            throw new CatalogError(`清单里「${entry.name}」的 redirect 目标不合规矩：${JSON.stringify(value)}`);
          }
          const expanded = value.replaceAll("{tool}", toolDir).replaceAll("{home}", toolHome);
          if (!expanded.startsWith("/") || /(^|\/)\.\.(\/|$)/.test(expanded)) {
            throw new CatalogError(`清单里「${entry.name}」的 redirect 目标必须是干净的绝对路径：${JSON.stringify(value)}`);
          }
          if (!under(expanded, toolDir) && !under(expanded, toolHome)) {
            throw new CatalogError(`清单里「${entry.name}」的 redirect 目标必须在这个工具的目录或家目录下面：${JSON.stringify(value)}`);
          }
          redirect[key] = expanded;
        }
        item.redirect = redirect;
      }
      // 1.7.4：统一入口 zc-tool 的 cc 动作用的清单字段 cc（可选；不写 = 这个工具不支持 cc）。
      // headers 是头目录模板，只认 {tool}（files/cli/<名字>）和 {engine}（引擎目录）两种占位符；展开后必须落在允许的根下面：
      // 这个工具自己的目录、engine/glibc-include、engine/cli/r-include；不许绝对路径模板、不许 ..。写错的清单在这里抛
      // CatalogError（和 glibc / redirect 一个规矩）。头目录 / 工具目录不存在不算错（设备端解压可能还没做）。
      if (entry.cc !== undefined) {
        const cc = entry.cc;
        const label = `清单里「${entry.name}」的 cc`;
        if (!cc || typeof cc !== "object" || Array.isArray(cc)) throw new CatalogError(`${label} 必须是一个对象`);
        for (const key of Object.keys(cc)) {
          if (key !== "headers" && key !== "unavailable") throw new CatalogError(`${label} 有不认识的字段 ${JSON.stringify(key)}`);
        }
        if (!Array.isArray(cc.headers)) throw new CatalogError(`${label}.headers 必须是数组`);
        const toolDir = resolved(rules.appDir, "files", "cli", entry.name);
        const headers = [];
        for (const raw of cc.headers) {
          if (typeof raw !== "string" || raw.length === 0 || /[\u0000-\u001f\u007f]/.test(raw)) {
            throw new CatalogError(`${label}.headers 里有一项不合规矩：${JSON.stringify(raw)}`);
          }
          const prefix = raw === "{tool}" || raw.startsWith("{tool}/") ? "{tool}" : raw === "{engine}" || raw.startsWith("{engine}/") ? "{engine}" : null;
          if (!prefix) throw new CatalogError(`${label}.headers 必须以 {tool}/ 或 {engine}/ 开头：${JSON.stringify(raw)}`);
          if (/[{}]/.test(raw.slice(prefix.length))) throw new CatalogError(`${label}.headers 只认 {tool} / {engine} 两种占位符：${JSON.stringify(raw)}`);
          if (/(^|\/)\.\.(\/|$)/.test(raw)) throw new CatalogError(`${label}.headers 里不许有 ..：${JSON.stringify(raw)}`);
          const expanded = raw.replaceAll("{tool}", toolDir).replaceAll("{engine}", engineRoot);
          if (!expanded.startsWith("/") || /(^|\/)\.\.(\/|$)/.test(expanded)) {
            throw new CatalogError(`${label}.headers 展开后必须是一条干净的绝对路径：${JSON.stringify(raw)}`);
          }
          const target = resolved(path.normalize(expanded));
          if (!underPath(target, toolDir) && !underPath(target, glibcIncludeRoot) && !underPath(target, rIncludeRoot)) {
            throw new CatalogError(`${label}.headers 展开后必须落在工具自己的目录、engine/glibc-include 或 engine/cli/r-include 下面：${JSON.stringify(raw)}`);
          }
          headers.push(target);
        }
        let unavailable;
        if (cc.unavailable !== undefined) {
          // 花括号也不许出现：原生解析器（cli-policy.h 的 zc_json_object）数花括号时不看字符串里的转义。
          if (typeof cc.unavailable !== "string" || cc.unavailable.length === 0 || cc.unavailable.length > 1023 || /[\u0000-\u001f\u007f{}]/.test(cc.unavailable)) {
            throw new CatalogError(`${label}.unavailable 必须是非空说明（不超过 1023 字、不含控制字符和花括号），现在是 ${JSON.stringify(cc.unavailable)}`);
          }
          unavailable = cc.unavailable;
        }
        const target = { glibc: entry.glibc ?? "231", headers };
        if (unavailable !== undefined) target.unavailable = unavailable;
        ccTargets[entry.name] = target;
      }
      tools[entry.name] = item;
    }
    // 每一套的库目录：只有清单里有工具用这一套时才写进规则文件（没有工具用它时，规则文件和以前一个字节不变）。
    // 窄权限（tools/native/cli-policy.h）按每个工具自己的 glibc 一项，把只读名单里的 glibcDir 换成 glibc<编号>Dir：各套隔离。
    const glibcDirs = {};
    for (const id of GLIBC_SET_IDS) {
      if (Object.values(tools).some((item) => item.glibc === id)) glibcDirs[`glibc${id}Dir`] = resolved(engineDir, `glibc${id}`);
    }
    // 共用的时区库目录：只有清单里有工具声明了 systemTimezone 时才写（没有工具用它时，规则文件和以前一个字节不变）。
    if (Object.values(tools).some((item) => item.systemTimezone === true)) glibcDirs.zoneinfoDir = resolved(engineDir, "zoneinfo");
    // 外置工具调内置命令（1.7.4）：cliPolicy.builtin，和 tools / cc 平级。表来自 engine/cli/builtin-tools.mjs（懒加载；
    // 拷走单独用时缺这个文件不会崩，写成空对象，原生入口失败关闭）。占位符在这里展开成解析后的真实路径；
    // 名字 / 值 / 条数 / 危险变量名不合规矩的直接抛 CatalogError（不能带进规则文件，也不能当成算不出来吞掉）。
    // **键名不能叫 tools**（原生 zc_json_key 是范围里的字符串查找，会在 cliPolicy 里找第一个 "tools"）。
    const appRoot = resolved(rules.appDir);
    const cacheRoot = resolved(appRoot, "cache");
    const nativeRoot = typeof env.ZCODE_NATIVE_DIR === "string" && env.ZCODE_NATIVE_DIR.startsWith("/")
      ? resolved(env.ZCODE_NATIVE_DIR)
      : resolved(appRoot, "files", "native");
    const builtin = {};
    const builtinTools = builtinToolsModule();
    if (builtinTools) {
      const table = builtinTools.BUILTIN_ENV;
      const commands = builtinTools.BUILTIN_COMMANDS;
      const forbidden = builtinTools.isForbiddenBuiltinEnvName;
      const expand = builtinTools.expandBuiltinEnv;
      if (!table || typeof table !== "object" || Array.isArray(table)) {
        throw new CatalogError("builtin 规则表（engine/cli/builtin-tools.mjs 的 BUILTIN_ENV）必须是一个对象");
      }
      if (!Array.isArray(commands) || commands.length === 0) throw new CatalogError("builtin 规则表缺 BUILTIN_COMMANDS");
      if (typeof forbidden !== "function") throw new CatalogError("builtin 规则表缺 isForbiddenBuiltinEnvName");
      if (typeof expand !== "function") throw new CatalogError("builtin 规则表缺 expandBuiltinEnv");
      const allowedCommands = new Set();
      for (const name of commands) {
        if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
          throw new CatalogError(`builtin 规则表的命令名不合规矩：${JSON.stringify(name)}`);
        }
        allowedCommands.add(name);
      }
      for (const name of Object.keys(table)) {
        if (!allowedCommands.has(name)) throw new CatalogError(`builtin 规则表里有不在白名单里的命令：${JSON.stringify(name)}`);
      }
      for (const name of commands) {
        if (!Object.prototype.hasOwnProperty.call(table, name)) throw new CatalogError(`builtin 规则表缺命令：${name}`);
      }
      for (const [name, rawEnv] of Object.entries(table)) {
        if (!rawEnv || typeof rawEnv !== "object" || Array.isArray(rawEnv)) {
          throw new CatalogError(`builtin 规则表里「${name}」的环境必须是一个对象`);
        }
        const entries = Object.entries(rawEnv);
        if (entries.length === 0) throw new CatalogError(`builtin 规则表里「${name}」的环境不能是空的`);
        if (entries.length > 32) throw new CatalogError(`builtin 规则表里「${name}」的环境最多 32 条，现在有 ${entries.length} 条`);
        const expanded = {};
        for (const [key, value] of entries) {
          const label = `builtin 规则表里「${name}」的 ${JSON.stringify(key)}`;
          if (typeof key !== "string" || key.length === 0 || key.length > 63 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            throw new CatalogError(`${label}：变量名不合规矩`);
          }
          if (forbidden(key)) throw new CatalogError(`${label}：是危险变量名，不能出现在 builtin 的规则表里`);
          if (typeof value !== "string" || value.length === 0) throw new CatalogError(`${label}：值必须是非空字符串`);
          if (/[\u0000-\u001f\u007f]/.test(value)) throw new CatalogError(`${label}：值里不能有控制字符`);
          const result = expand(value, { appDir: appRoot, engineDir: engineRoot, nativeDir: nativeRoot, cacheDir: cacheRoot });
          if (typeof result !== "string" || /[{}]/.test(result)) throw new CatalogError(`${label}：占位符不认识：${JSON.stringify(value)}`);
          if (/[\u0000-\u001f\u007f]/.test(result)) throw new CatalogError(`${label}：展开后的值里有控制字符`);
          if (Buffer.byteLength(result, "utf8") > 1024) throw new CatalogError(`${label}：展开后的值超过 1024 字节`);
          if (Object.prototype.hasOwnProperty.call(expanded, key)) throw new CatalogError(`${label}：重复的变量名`);
          expanded[key] = result;
        }
        // make：和 engine/gcc-tools.mjs:103 同一式的 5 个 GCC 参数；算不出来（没带/没解压）就不写这一项，不写空值。
        if (name === "make" && typeof builtinTools.builtinGccFlags === "function") {
          const flags = builtinTools.builtinGccFlags(appRoot);
          if (typeof flags === "string" && flags.length > 0) {
            if (/[\u0000-\u001f\u007f{}]/.test(flags)) throw new CatalogError("builtin 规则表里「make」的 ZCODE_GCC_FLAGS 有不认识的字符");
            if (Buffer.byteLength(flags, "utf8") > 1024) throw new CatalogError("builtin 规则表里「make」的 ZCODE_GCC_FLAGS 超过 1024 字节");
            if (!Object.prototype.hasOwnProperty.call(expanded, "ZCODE_GCC_FLAGS")) expanded.ZCODE_GCC_FLAGS = flags;
          }
        }
        builtin[name] = { env: expanded };
      }
    }
    const cliPolicy = {
      appDir: resolved(rules.appDir),
      workspaceRoot: resolved(rules.appDir, "files", "home", ".zcode", "workspace"),
      defaultWorkspace: resolved(rules.appDir, "files", "home", ".zcode", "workspace", "default"),
      projectsRoot: resolved(rules.appDir, "files", "home", ".zcode", "projects"),
      glibcDir: resolved(engineDir, "glibc"),
      ...glibcDirs,
      certsDir: resolved(engineDir, "cli-certs"),
      tools,
      // 1.7.4：统一入口 zc-tool run 短写法的启动补参（借运行时工具的工具）：<工具名> -> { jvm, classpath, main, defaults, locale }。
      // 和 tools / cc / builtin 平级；**键名不能叫 tools**（原生 zc_cli_policy_tool 在 cliPolicy 里找第一个 "tools"）。
      runtimeLaunch,
      // 1.7.4：统一入口 zc-tool cc 动作读的规则表，和 tools 平级。**键名不能叫 tools**：原生 cli-policy.h 的 zc_json_key
      // 是在范围里找第一个同名键的字符串查找，zc_cli_policy_tool 在 cliPolicy 范围里找第一个 "tools"——新对象里再出现
      // tools 会让窄权限取错对象。所以叫 targets，测试钉着 cc 里没有 tools 键、cliPolicy 里只有一个 "tools"。
      cc: {
        glibcIncludes,
        targets: ccTargets,
      },
      // 1.7.4：统一入口 zc-tool builtin 动作读的规则表：命令名 -> { env: {固定键值} }，和 tools / cc 平级。
      builtin,
    };
    const payload = {
      scope,
      rw: scope === "storage" ? ["/"] : [...rules.rwRoots, "/dev"],
      ro: rules.roRoots,
      protected: rules.protectedRoots,
      secret,
      log: path.join(appDir, "files", "logs", "zcguard.log"),
      // Node 文件护栏自己的拦截记录（1.6.8）：原生那一层只给「本 App 的 Node 进程、只追加、只这一个文件」放行，
      // 否则模型用命令起的子进程那一份记录全丢（files/logs 在受保护名单里）。和 file-guard.cjs 里写的是同一个路径。
      fileGuardLog: path.join(appDir, "files", "logs", "file-guard.log"),
      // CLI（1.6.6）：工具装在 files/cli 下，每个工具的家在 files/cli-home/<名字>；
      // 这个例外只对「正在跑某个已装工具」的进程生效（原生那一层看进程真正在执行的代码来自哪里，见 guard.c 的 cli_tool_name）。
      // 这两个也要是解析后的真实路径，理由同上。2026-12-13 查到第一版漏了这一步（写的是 /data/user/0/… 的原始写法），
      // 和原生那一层判定用的 /data/data/… 永远对不上：例外不生效，工具读不了自己的家。
      cliRoot: resolved(rules.appDir, "files", "cli"),
      cliHome: resolved(rules.appDir, "files", "cli-home"),
      cliPolicy,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(temporary, file);
    log(`native guard rules: ${payload.rw.length} writable, ${payload.ro.length} read-only, ${payload.protected.length} protected roots (scope ${scope})`);
    return file;
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    log(`native guard rules unavailable: ${error && error.message}`);
    return null;
  }
}

module.exports = { writeGuardRules, borrowRuleFunction, GLIBC_SET_IDS };
