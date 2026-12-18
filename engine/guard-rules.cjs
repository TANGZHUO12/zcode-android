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
    const secret = rules.secretRoots.map(root => resolved(root));
    // 外置 CLI 工具的窄权限（1.6.7）：glibc 版护栏（只跑在启动器拉起来的外置工具里）加载这份规则之后，
    // 按 cliPolicy 把读写范围原地收窄——当前工作区、工具自己的家、本项目依赖目录里属于它的那一块；其余一律拒绝。
    // 每个工具启动前要预留多少内存（固定值 memoryMb，或按设备总内存的百分比 memoryPercent）、项目依赖子目录（deps）、
    // 要不要把 PYTHONUSERBASE 指过去（userBase），都来自 CLI 的清单（engine/cli/state.mjs），这里不另抄一份。
    const { CATALOG } = require("./cli/state.mjs");
    const tools = {};
    for (const entry of CATALOG) {
      const item = entry.memoryPercent ? { memoryPercent: entry.memoryPercent } : { memoryMb: entry.memoryMb };
      if (entry.depsSubdir) item.deps = entry.depsSubdir;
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
      // 1.7.2：systemTimezone（可选，只能是布尔）。为 true 时启动器读设备的时区，给工具设 TZ，并把引擎目录里共用的时区库
      // （engine/zoneinfo，下面的 zoneinfoDir）交给它（TZDIR / PYTHONTZPATH）；窄权限给这一个工具放行那个目录（只读）。
      // 不写或 false 的工具不写这一项，环境、只读名单、规则文件对它们一个字节不变。
      if (entry.systemTimezone !== undefined) {
        if (typeof entry.systemTimezone !== "boolean") {
          throw new CatalogError(`清单里「${entry.name}」的 systemTimezone 只能是 true / false，现在是 ${JSON.stringify(entry.systemTimezone)}`);
        }
        if (entry.systemTimezone) item.systemTimezone = true;
      }
      // 1.7.2：安装器新加的可选字段（maxTotalBytes / maxEntries / extraPackages / homeSupport / downloadTimeoutMs）的清单校验，
      // 和安装器用的是同一个函数（engine/cli/install.mjs）：写错的清单在电脑上就抛错，不带进规则文件。
      catalogFieldsValidator()(entry, (message) => new CatalogError(message));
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
    const cliPolicy = {
      appDir: resolved(rules.appDir),
      workspaceRoot: resolved(rules.appDir, "files", "home", ".zcode", "workspace"),
      defaultWorkspace: resolved(rules.appDir, "files", "home", ".zcode", "workspace", "default"),
      projectsRoot: resolved(rules.appDir, "files", "home", ".zcode", "projects"),
      glibcDir: resolved(engineDir, "glibc"),
      ...glibcDirs,
      certsDir: resolved(engineDir, "cli-certs"),
      tools,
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
