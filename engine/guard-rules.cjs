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
    const payload = {
      scope,
      rw: scope === "storage" ? ["/"] : [...rules.rwRoots, "/dev"],
      ro: rules.roRoots,
      protected: rules.protectedRoots,
      log: path.join(appDir, "files", "logs", "zcguard.log"),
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
