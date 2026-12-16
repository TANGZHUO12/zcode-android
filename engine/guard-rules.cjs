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
const fs = require("node:fs");
const path = require("node:path");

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
      tools[entry.name] = item;
    }
    const cliPolicy = {
      appDir: resolved(rules.appDir),
      workspaceRoot: resolved(rules.appDir, "files", "home", ".zcode", "workspace"),
      defaultWorkspace: resolved(rules.appDir, "files", "home", ".zcode", "workspace", "default"),
      projectsRoot: resolved(rules.appDir, "files", "home", ".zcode", "projects"),
      glibcDir: resolved(engineDir, "glibc"),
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
    log(`native guard rules unavailable: ${error && error.message}`);
    return null;
  }
}

module.exports = { writeGuardRules, borrowRuleFunction };
