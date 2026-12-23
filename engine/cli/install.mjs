// CLI 工具安装器与卸载器（1.6.7）。
//
// 装的过程（任何一步不对就整份回滚，不留半个工具，装完成功或失败都立刻删下载包和 staging）：
//   0. 先清掉上次装到一半被杀掉留下的 .staging-* / .old-* 和残留下载包
//   1. 幂等 / 不降级判断（同版本直接返回 already；内容指纹只用于完整性/来源核对，不触发更新或附件修复；
//      清单更旧不降级；安装保留家目录和用户的 enabled / mode）
//   2. 空间预检（fs.statfsSync：剩余空间必须 >= 压缩包 + 解压后目标 + 100 MB）
//   3. 多源流式下载 + 边下边算 sha256 + 字节数和校验值核对（download.mjs）
//   4. 按 archive 类型解包：zip-single / zip-tree / tar-gz-tree / tar-xz-pick / deb-pick（多包，tar.mjs）/ files（1.7.4：多个文件逐个落到 dest）；
//      可选的 extraPackages（一组附加 .deb）和主包一起先全部下载、校验，再统一解到同一个 staging，解完立刻删包；
//      files 格式落盘后按清单的 extract 从某个 jar 里取条目（核字节数和 sha256）写到 staging/<dest>
//   5. 核对入口存在
//   6. 原子切换：旧目录改名 .old-<名字> → staging 改名到位 → 写注册表并读回核对 → 才删 .old-
//   7. 家目录只在没有的时候建（升级不动）；可选的 homeSupport 往家里补缺的文件（不覆盖已存在的，写失败只记日志）
//
// 清单条目可选字段（1.7.x，给 C# / .NET SDK 这类工具加；老条目不写就完全照旧）：
//   maxTotalBytes / maxEntries   整树解包（tar-gz-tree）的总字节 / 条目上限（默认 512 MiB / 30000）
//   extraPackages                主包之外的一组 .deb（形状同 deb-pick 的 packages）
//   homeSupport                  在 engine/cli/ 下的目录名：装完后往工具的家预置缺的文件
//   downloadTimeoutMs            这一个工具的下载总时限（默认 10 分钟）
//   requires（1.7.4）            装之前必须已装且没被停用的另一个工具名（SQLLine 要外置 JDK）
//   extract（1.7.4）             files 格式落盘后从某个 jar 里取出的条目（{ jar, entry, dest, bytes, sha256 }）
//   launch / runtime / heap     启动参数（借哪个运行时工具、JVM / 类路径 / 默认参数）的清单字段，装在 run.mjs / runtime-launch.mjs 用
// 这几个字段的清单校验在 validateCatalogEntryFields（清单预检，装之前一定先过它）。
//   8. finally：无论成功或失败，立刻删下载包和 staging
//
// 删的过程：只删这个工具自己的程序目录、家目录、.disabled 标记和注册表那一条，并核对真的没了。
//
// 抛出来的错（存不下、包不对、注册表没写进去）回给设置页显示，用 t() 取（engine/i18n）：设置页经 cli/http.mjs 进来时按界面语言。
// log(...) 那些只进日志，一直是中文。
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { openZip, ZipError } from "../documents/zip.mjs";
import { t } from "../i18n/index.mjs";
import { catalogText } from "./catalog-text.mjs";
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_TOTAL_TIMEOUT_MS, downloadWithMirrors } from "./download.mjs";
import {
  CATALOG,
  catalogEntry,
  directorySize,
  homeDir,
  isDisabled,
  normalizeRecord,
  readRegistry,
  removeDirectory,
  setDisabled,
  toolDir,
  writeRegistry,
} from "./state.mjs";
import { extractDebPick, extractTarGzTree, extractTarXzPick, extractZipTree, sanitizeEntryPath } from "./tar.mjs";

const EXTRA_FREE_BYTES = 100 * 1024 * 1024; // 100 MB 缓冲

const MB = 1024 * 1024;
const MIN_MAX_TOTAL_BYTES = 512 * MB;
const MAX_MAX_TOTAL_BYTES = 2 * 1024 * MB;
const MIN_MAX_ENTRIES = 10_000;
const MAX_MAX_ENTRIES = 100_000;
const MIN_DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
const HOME_DIR_MODE = 0o700;
const HOME_FILE_MODE = 0o600;

/**
 * 清单 depsEnv 允许写死的环境变量名（独立白名单；不要用 envNameForbidden 反过来卡它）。
 * 前八个是当前项目级依赖用到的；后七个是给 LaTeX 预留的，先只开放名字，不在清单里加条目。
 */
export const DEPS_ENV_ALLOWED = Object.freeze([
  "R_LIBS_USER",
  "PUB_CACHE",
  "NUGET_PACKAGES",
  "NUGET_HTTP_CACHE_PATH",
  "COMPOSER_CACHE_DIR",
  "GRADLE_USER_HOME",
  "MAVEN_OPTS",
  "ANDROID_USER_HOME",
  "TEXMFROOT",
  "TEXMFDIST",
  "TEXMF",
  "TEXMFVAR",
  "TEXFORMATS",
  "TEXMFCNF",
  "FONTCONFIG_FILE",
]);

/** 清单 readDeps 只允许当前项目桶里的这两个相对目录；其它目录、其它项目一律不认。 */
export const READ_DEPS_ALLOWED = Object.freeze(["deps/jdk", "deps/android-sdk"]);

/** 清单 readAppDirs 只允许这个 App 目录（只读）；其它 App 目录不认。 */
export const READ_APP_DIRS_ALLOWED = Object.freeze(["files/build-tools"]);

/** depsEnv 里值是文件路径（不是目录）的变量：只建父目录、不建最后一段，已存在时必须是普通文件。 */
export const DEPS_ENV_FILE_VARS = Object.freeze(["FONTCONFIG_FILE"]);

const DEPS_ENV_ALLOWED_SET = new Set(DEPS_ENV_ALLOWED);
const DEPS_ENV_FILE_VARS_SET = new Set(DEPS_ENV_FILE_VARS);

/** depsEnv 的值模板：恰好一个 {deps}，后缀只能是干净的相对路径；MAVEN_OPTS 只认 -Dmaven.repo.local=...；文件型变量必须指向文件。 */
function depsEnvValueAllowed(name, value) {
  if (typeof value !== "string" || value.length === 0) return false;
  if (Buffer.byteLength(value, "utf8") > 511) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const marker = "{deps}";
  if (value.split(marker).length - 1 !== 1) return false;
  if (/[{}]/.test(value.split(marker).join(""))) return false;
  let template = value;
  if (name === "MAVEN_OPTS") {
    const prefix = "-Dmaven.repo.local=";
    if (!value.startsWith(`${prefix}${marker}`)) return false;
    template = value.slice(prefix.length);
  }
  if (!template.startsWith(marker)) return false;
  const suffix = template.slice(marker.length);
  if (suffix === "") return !DEPS_ENV_FILE_VARS_SET.has(name);
  if (!suffix.startsWith("/")) return false;
  const segments = suffix.slice(1).split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== ".." && /^[A-Za-z0-9._-]+$/.test(segment));
}

/** depsSubdir / readDeps 的单段/相对路径安全检查。 */
function safeSingleSegment(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value, "utf8") <= 63 &&
    value !== "." &&
    value !== ".." &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}

/** 校验出错时显示的值（BigInt 之类 JSON.stringify 会抛的也能显示）。 */
function describeValue(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 干净的相对路径：非空、不以 / 开头、不含 ..、空字节、反斜杠、空段和控制字符。 */
function isCleanRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 1024) return false;
  if (value.startsWith("/") || value.includes("\0") || value.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * 清单条目新加的可选字段（1.7.x）的校验：maxTotalBytes / maxEntries / extraPackages / homeSupport / downloadTimeoutMs。
 * 不写（undefined）全部合法；写了就得合规矩，否则抛错（默认 Error；调用方要自己的错误类型就传 makeError）。
 * 用安装器装的时候 installTool 一定先调用它；state.mjs / guard-rules.cjs 的清单校验也可以直接接这一行：
 *   validateCatalogEntryFields(entry, (message) => new CatalogError(message));
 */
export function validateCatalogEntryFields(entry, makeError = (message) => new Error(message)) {
  if (!entry || typeof entry !== "object") return;
  const name = entry.name;
  const fail = (field, requirement, value) => {
    throw makeError(`清单里「${name}」的 ${field} ${requirement}，现在是 ${describeValue(value)}`);
  };

  // 1.7.5：项目级依赖字段。depsSubdir 是哈希桶下的单段目录名；depsEnv/xdgDeps 都要求它。
  if (entry.depsSubdir !== undefined) {
    if (!safeSingleSegment(entry.depsSubdir)) {
      fail("depsSubdir", "必须是 1–63 字节的单段安全名（字母数字开头，可含 . _ -，不能是 . 或 ..）", entry.depsSubdir);
    }
  }
  if (entry.xdgDeps !== undefined) {
    if (typeof entry.xdgDeps !== "boolean") fail("xdgDeps", "只能是 true / false", entry.xdgDeps);
    if (entry.xdgDeps && entry.depsSubdir === undefined) {
      fail("xdgDeps", "为 true 时必须同时写 depsSubdir（否则没有项目级目录可指）", entry.xdgDeps);
    }
  }
  if (entry.depsEnv !== undefined) {
    if (!entry.depsEnv || typeof entry.depsEnv !== "object" || Array.isArray(entry.depsEnv)) {
      fail("depsEnv", "必须是一个对象", entry.depsEnv);
    }
    if (entry.depsSubdir === undefined) {
      fail("depsEnv", "要求这个工具同时写 depsSubdir（只设环境变量的话护栏不放行那个目录）", entry.depsEnv);
    }
    const pairs = Object.entries(entry.depsEnv);
    if (pairs.length === 0) fail("depsEnv", "不能是空对象（不写这个字段就是没有）", entry.depsEnv);
    if (pairs.length > 8) fail("depsEnv", "最多 8 条", pairs.length);
    const staticNames = new Set(entry.env && typeof entry.env === "object" && !Array.isArray(entry.env) ? Object.keys(entry.env) : []);
    for (const [key, value] of pairs) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key.length > 63) {
        fail(`depsEnv.${key}`, "变量名不合规矩（字母/下划线开头，最长 63 字节）", key);
      }
      if (!DEPS_ENV_ALLOWED_SET.has(key)) {
        fail(`depsEnv.${key}`, `不在允许的项目级环境变量白名单（${DEPS_ENV_ALLOWED.join("、")}）里`, key);
      }
      if (staticNames.has(key)) {
        fail(`depsEnv.${key}`, "和清单 env 里的同名变量冲突（启动器会在静态 env 之后覆盖它）", key);
      }
      if (!depsEnvValueAllowed(key, value)) {
        fail(
          `depsEnv.${key}`,
          key === "MAVEN_OPTS"
            ? "只允许 -Dmaven.repo.local={deps} 或 -Dmaven.repo.local={deps}/<干净相对路径>"
            : DEPS_ENV_FILE_VARS_SET.has(key)
              ? "是文件型变量，必须指向 {deps}/<干净相对路径>（不能是 {deps} 本身；禁止 ..、其它占位符、控制字符、超过 511 字节）"
              : "必须恰好含一个 {deps}，且只能是 {deps} 或 {deps}/<干净相对路径>（禁止 ..、其它占位符、控制字符、超过 511 字节）",
          value,
        );
      }
    }
  }
  if (entry.readDeps !== undefined) {
    if (!Array.isArray(entry.readDeps) || entry.readDeps.length === 0) {
      fail("readDeps", "必须是非空数组（当前只允许 deps/jdk、deps/android-sdk）", entry.readDeps);
    }
    if (entry.depsSubdir === "deps") {
      fail("readDeps", "depsSubdir 不能叫 deps（会和只读的 readDeps 重叠，变成可写）", entry.depsSubdir);
    }
    const seen = new Set();
    for (const value of entry.readDeps) {
      if (typeof value !== "string" || !READ_DEPS_ALLOWED.includes(value)) {
        fail("readDeps", `只允许 ${READ_DEPS_ALLOWED.join("、")}`, value);
      }
      if (seen.has(value)) fail("readDeps", "不能重复", value);
      seen.add(value);
    }
  }
  if (entry.readAppDirs !== undefined) {
    if (!Array.isArray(entry.readAppDirs) || entry.readAppDirs.length === 0) {
      fail("readAppDirs", "必须是非空数组（当前只允许 files/build-tools）", entry.readAppDirs);
    }
    const seen = new Set();
    for (const value of entry.readAppDirs) {
      if (typeof value !== "string" || !READ_APP_DIRS_ALLOWED.includes(value)) {
        fail("readAppDirs", `只允许 ${READ_APP_DIRS_ALLOWED.join("、")}`, value);
      }
      if (seen.has(value)) fail("readAppDirs", "不能重复", value);
      seen.add(value);
    }
  }
  if (entry.rssLimitPercent !== undefined) {
    const value = entry.rssLimitPercent;
    if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
      fail("rssLimitPercent", "必须是 1–100 的整数", value);
    }
  }
  if (entry.rssLimitKb !== undefined && entry.rssLimitKb !== null) {
    const value = entry.rssLimitKb;
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail("rssLimitKb", "必须是正整数或 null", value);
    }
  }

  if (entry.maxTotalBytes !== undefined) {
    const value = entry.maxTotalBytes;
    if (!Number.isSafeInteger(value) || value < MIN_MAX_TOTAL_BYTES || value > MAX_MAX_TOTAL_BYTES) {
      fail(
        "maxTotalBytes",
        `必须是 ${MIN_MAX_TOTAL_BYTES / MB} MiB 到 ${MAX_MAX_TOTAL_BYTES / MB / 1024} GiB 之间的整数`,
        value,
      );
    }
  }
  if (entry.maxEntries !== undefined) {
    const value = entry.maxEntries;
    if (!Number.isSafeInteger(value) || value < MIN_MAX_ENTRIES || value > MAX_MAX_ENTRIES) {
      fail("maxEntries", `必须是 ${MIN_MAX_ENTRIES} 到 ${MAX_MAX_ENTRIES} 之间的整数`, value);
    }
  }
  if (entry.extraPackages !== undefined) {
    if (!Array.isArray(entry.extraPackages)) {
      fail("extraPackages", "必须是数组", entry.extraPackages);
    }
    entry.extraPackages.forEach((pkg, index) => {
      const at = `extraPackages[${index}]`;
      if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) fail(at, "必须是一个对象", pkg);
      if (typeof pkg.file !== "string" || pkg.file.length === 0) {
        fail(`${at}.file`, "必须是非空字符串", pkg.file);
      }
      if (
        !Array.isArray(pkg.urls) ||
        pkg.urls.length === 0 ||
        pkg.urls.some((url) => typeof url !== "string" || url.length === 0)
      ) {
        fail(`${at}.urls`, "必须是非空字符串数组", pkg.urls);
      }
      if (!Number.isSafeInteger(pkg.bytes) || pkg.bytes <= 0) {
        fail(`${at}.bytes`, "必须是正整数", pkg.bytes);
      }
      if (typeof pkg.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(pkg.sha256)) {
        fail(`${at}.sha256`, "必须是 64 位小写十六进制校验值", pkg.sha256);
      }
      if (!Array.isArray(pkg.pick) || pkg.pick.length === 0) {
        fail(`${at}.pick`, "必须是非空数组", pkg.pick);
      }
      pkg.pick.forEach((rule, ruleIndex) => {
        const ruleAt = `${at}.pick[${ruleIndex}]`;
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) fail(ruleAt, "必须是一个对象", rule);
        const hasExact = rule.exact !== undefined;
        const hasSubtree = rule.subtree !== undefined;
        if (hasExact === hasSubtree) {
          fail(ruleAt, "必须且只能写 exact 或 subtree 其中一种规则", rule);
        }
        if (hasExact) {
          if (typeof rule.exact !== "string" || rule.exact.length === 0) {
            fail(`${ruleAt}.exact`, "必须是非空字符串", rule.exact);
          }
          if (typeof rule.dest !== "string" || rule.dest.length === 0) {
            fail(`${ruleAt}.dest`, "必须是非空字符串", rule.dest);
          }
        } else {
          if (typeof rule.subtree !== "string" || rule.subtree.length === 0) {
            fail(`${ruleAt}.subtree`, "必须是非空字符串", rule.subtree);
          }
          if (rule.dest !== undefined && typeof rule.dest !== "string") {
            fail(`${ruleAt}.dest`, "必须是字符串", rule.dest);
          }
          if (
            rule.exclude !== undefined &&
            (!Array.isArray(rule.exclude) || rule.exclude.some((pattern) => typeof pattern !== "string" || pattern.length === 0))
          ) {
            fail(`${ruleAt}.exclude`, "必须是非空 glob 字符串数组", rule.exclude);
          }
        }
        if (rule.mode !== undefined && (!Number.isSafeInteger(rule.mode) || rule.mode < 0 || rule.mode > 0o777)) {
          fail(`${ruleAt}.mode`, "必须是 0 到 0777 之间的整数", rule.mode);
        }
      });
    });
  }
  if (entry.homeSupport !== undefined) {
    const value = entry.homeSupport;
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > 255 ||
      value === "." ||
      value === ".." ||
      /[\/\\\u0000-\u001f\u007f]/.test(value)
    ) {
      fail("homeSupport", "必须是 engine/cli 下的一个目录名（不含路径分隔符，不是 . 或 ..）", value);
    }
  }
  if (entry.unpackPeakBytes !== undefined) {
    if (!Number.isSafeInteger(entry.unpackPeakBytes) || entry.unpackPeakBytes <= 0) {
      fail("unpackPeakBytes", "必须是正整数（下载/解包阶段磁盘峰值字节上界）", entry.unpackPeakBytes);
    }
  }
  if (entry.downloadTimeoutMs !== undefined) {
    const value = entry.downloadTimeoutMs;
    if (!Number.isSafeInteger(value) || value < MIN_DOWNLOAD_TIMEOUT_MS || value > MAX_DOWNLOAD_TIMEOUT_MS) {
      fail(
        "downloadTimeoutMs",
        `必须是 ${MIN_DOWNLOAD_TIMEOUT_MS} 到 ${MAX_DOWNLOAD_TIMEOUT_MS} 之间的整数（1 到 60 分钟）`,
        value,
      );
    }
  }
  // 1.7.4：requires / runtime 必须是清单里另一个 kind 为 glibc 的工具的名字。
  for (const field of ["requires", "runtime"]) {
    const value = entry[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length === 0) {
      fail(field, "必须是清单里另一个 glibc 工具的名字", value);
    }
    if (value === entry.name) fail(field, "不能指向它自己", value);
    const target = CATALOG.find((other) => other && other.name === value);
    if (!target || target.kind !== "glibc") {
      fail(field, "必须是清单里另一个 kind 为 glibc 的工具的名字", value);
    }
  }
  // 1.7.4：launch（借运行时工具启动时的程序、JVM 选项、类路径、主类、默认参数）。
  if (entry.launch !== undefined) {
    const launch = entry.launch;
    if (!launch || typeof launch !== "object" || Array.isArray(launch)) fail("launch", "必须是一个对象", launch);
    if (!isCleanRelativePath(launch.program)) {
      fail("launch.program", "必须是相对路径（不以 / 开头、不含 ..、空字节）", launch.program);
    }
    const pythonLaunch = launch.mode === "python";
    if (launch.mode !== undefined && !pythonLaunch) fail("launch.mode", "只支持 python；Java 借运行时不写 mode", launch.mode);
    if (pythonLaunch) {
      if (launch.jvm !== undefined) fail("launch.jvm", "Python 模式不要写 JVM 参数；解释器选项写在 args", launch.jvm);
      if (launch.classpath !== undefined && launch.classpath !== "") {
        fail("launch.classpath", "Python 模式没有类路径，不要写", launch.classpath);
      }
      if (!Array.isArray(launch.args)) fail("launch.args", "Python 模式必须是字符串数组（没有固定参数就写 []）", launch.args);
      launch.args.forEach((item, index) => {
        if (typeof item !== "string" || item.length === 0 || item.length > 511 || /\s/.test(item) || /[\u0000-\u001f\u007f]/.test(item)) {
          fail(`launch.args[${index}]`, "必须是非空、不含空白和控制字符的字符串", item);
        }
        if (/[{}]/.test(item.replaceAll("{tool}", "").replaceAll("{home}", ""))) {
          fail(`launch.args[${index}]`, "只认 {tool} / {home} 两种占位符", item);
        }
      });
      if (!isCleanRelativePath(launch.main) || /\s/.test(launch.main)) {
        fail("launch.main", "Python 模式必须是相对工具目录、不含空白和 .. 的入口脚本路径", launch.main);
      }
    } else {
      if (launch.args !== undefined) fail("launch.args", "只有 launch.mode 为 python 时才写", launch.args);
      if (launch.jvm !== undefined) {
        if (!Array.isArray(launch.jvm)) fail("launch.jvm", "必须是数组", launch.jvm);
        launch.jvm.forEach((item, index) => {
          if (typeof item !== "string" || !item.startsWith("-D") || /\s/.test(item) || item.includes("\0")) {
            fail(`launch.jvm[${index}]`, "必须是以 -D 开头、不含空格的字符串", item);
          }
        });
      }
      if (typeof launch.classpath !== "string" || launch.classpath.length === 0) {
        fail("launch.classpath", "必须是非空字符串", launch.classpath);
      }
      launch.classpath.split(":").forEach((part, index) => {
        if (!isCleanRelativePath(part) || part.includes("*") || part.includes(" ")) {
          fail(`launch.classpath[${index}]`, "必须是冒号分隔的相对路径（不含 ..、*、空格）", part);
        }
      });
      if (typeof launch.main !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(launch.main)) {
        fail("launch.main", "必须像 a.b.C 这样的主类名", launch.main);
      }
    }
    if (launch.defaults !== undefined) {
      if (!Array.isArray(launch.defaults)) fail("launch.defaults", "必须是数组", launch.defaults);
      launch.defaults.forEach((pair, index) => {
        const at = `launch.defaults[${index}]`;
        if (!Array.isArray(pair) || pair.length !== 2) fail(at, "必须是 [名字, 值]", pair);
        const [optName, optValue] = pair;
        if (typeof optName !== "string" || !/^[A-Za-z]+$/.test(optName)) {
          fail(`${at}[0]`, "名字只能由字母组成", optName);
        }
        if (typeof optValue !== "string" || optValue.length === 0 || /[\u0000-\u001f\u007f]/.test(optValue)) {
          fail(`${at}[1]`, "值必须是非空字符串（不含控制字符）", optValue);
        }
      });
    }
  }
  // 1.7.4：files 格式（多个文件各自多源下载、逐个核字节数和 sha256，落到各自的 dest）。
  if (entry.archive === "files") {
    if (!Array.isArray(entry.packages) || entry.packages.length === 0) {
      fail("packages", "在 archive 为 files 时必须是非空数组", entry.packages);
    }
    entry.packages.forEach((pkg, index) => {
      const at = `packages[${index}]`;
      if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) fail(at, "必须是一个对象", pkg);
      if (typeof pkg.file !== "string" || pkg.file.length === 0) fail(`${at}.file`, "必须是非空字符串", pkg.file);
      if (
        !Array.isArray(pkg.urls) ||
        pkg.urls.length === 0 ||
        pkg.urls.some((url) => typeof url !== "string" || !url.startsWith("https://"))
      ) {
        fail(`${at}.urls`, "必须是非空数组，且每一项都是 https 地址", pkg.urls);
      }
      if (!Number.isSafeInteger(pkg.bytes) || pkg.bytes <= 0) fail(`${at}.bytes`, "必须是正整数", pkg.bytes);
      if (typeof pkg.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(pkg.sha256)) {
        fail(`${at}.sha256`, "必须是 64 位小写十六进制校验值", pkg.sha256);
      }
      if (!isCleanRelativePath(pkg.dest)) {
        fail(`${at}.dest`, "必须是干净的相对路径（不以 / 开头、不含 .. 和空字节）", pkg.dest);
      }
    });
  }
  // 1.7.4：extract（从已经落盘的 jar 里取条目；jar 必须是 packages 里某一项的 dest）。
  if (entry.extract !== undefined) {
    if (!Array.isArray(entry.extract)) fail("extract", "必须是数组", entry.extract);
    const packageDests = new Set(
      (Array.isArray(entry.packages) ? entry.packages : [])
        .map((pkg) => (pkg && typeof pkg === "object" ? pkg.dest : undefined))
        .filter((dest) => typeof dest === "string"),
    );
    entry.extract.forEach((item, index) => {
      const at = `extract[${index}]`;
      if (!item || typeof item !== "object" || Array.isArray(item)) fail(at, "必须是一个对象", item);
      if (typeof item.jar !== "string" || !packageDests.has(item.jar)) {
        fail(`${at}.jar`, "必须是 packages 里某一项的 dest", item.jar);
      }
      if (!isCleanRelativePath(item.entry)) {
        fail(`${at}.entry`, "必须是干净的相对路径（不以 / 开头、不含 .. 和空字节）", item.entry);
      }
      if (!isCleanRelativePath(item.dest)) {
        fail(`${at}.dest`, "必须是干净的相对路径（不以 / 开头、不含 .. 和空字节）", item.dest);
      }
      if (!Number.isSafeInteger(item.bytes) || item.bytes <= 0) fail(`${at}.bytes`, "必须是正整数", item.bytes);
      if (typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.sha256)) {
        fail(`${at}.sha256`, "必须是 64 位小写十六进制校验值", item.sha256);
      }
    });
  }
  // 1.7.4：heap（JVM 补参里的堆上限，形如 256m；不写就是 1024m）。
  if (entry.heap !== undefined) {
    if (typeof entry.heap !== "string" || !/^[1-9][0-9]*[mMgG]$/.test(entry.heap)) {
      fail("heap", "必须形如 256m（正整数 + m/M/g/G）", entry.heap);
    }
  }
}

/** 这一次安装的下载总时限：选项优先，其次清单里的 downloadTimeoutMs，没给就是默认 10 分钟。 */
export function resolveDownloadTimeoutMs(entry, overrideMs) {
  return overrideMs ?? entry?.downloadTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;
}

/** 正在装的那个工具的名字；同一时刻只装一个。 */
let installing = null;

/** 查询当前正在安装的工具名（没有则 null）。 */
export function currentInstalling() {
  return installing;
}

/** 装之前清掉上次装到一半留下的临时目录和残留下载包（进程被杀、手机重启都会留下）。 */
export function cleanStale(appDir, cacheDirOrLog, maybeLog) {
  const cacheDir = typeof cacheDirOrLog === "string" ? cacheDirOrLog : null;
  const log = typeof cacheDirOrLog === "function" ? cacheDirOrLog : typeof maybeLog === "function" ? maybeLog : () => {};

  const root = join(appDir, "files", "cli");
  try {
    // .old-<名字> 是「换版本换到一半」留下的：旧的已经改名、新的还没核对完就断了（进程被杀、手机重启）。
    // 注册表里记的还是旧版本（sha256 和清单里的不一样）→ 把旧的放回去，和注册表一致；
    // 注册表已经是新版本了（新的目录已经到位、注册表也写进去了）→ 只删 .old-。
    const registry = readRegistry(appDir);
    const entries = readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".old-")) {
        const name = entry.name.slice(".old-".length);
        const oldDir = join(root, entry.name);
        const record = registry[name];
        const current = catalogEntry(name);
        if (
          record &&
          current &&
          (typeof record.sha256 === "string" && typeof current.sha256 === "string"
            ? record.sha256 !== current.sha256
            : record.version !== current.version || record.sha256 !== current.sha256)
        ) {
          try {
            rmSync(join(root, name), { recursive: true, force: true });
            renameSync(oldDir, join(root, name));
            log(`上次更新「${name}」没做完：已经换回原来的版本（${record.version}）`);
          } catch (error) {
            log(`换不回「${name}」原来的版本：${error.message}`);
          }
        } else {
          try {
            rmSync(oldDir, { recursive: true, force: true });
            log(`清掉了上次留下的 ${entry.name}`);
          } catch (error) {
            log(`清不掉上次留下的 ${entry.name}：${error.message}`);
          }
        }
        continue;
      }
      if (!entry.name.startsWith(".staging-")) continue;
      try {
        rmSync(join(root, entry.name), { recursive: true, force: true });
        log(`清掉了上次留下的 ${entry.name}`);
      } catch (error) {
        log(`清不掉上次留下的 ${entry.name}：${error.message}`);
      }
    }
  } catch {
    // 目录都还没有：没什么可清的
  }

  // 解 .deb 时临时抽出来的 data.tar（extractDebPick 用的）：装到一半被杀会留在 <App>/cache/tmp/zc-deb-*
  try {
    const tmp = join(appDir, "cache", "tmp");
    for (const name of readdirSync(tmp)) {
      if (!name.startsWith("zc-deb-")) continue;
      try {
        rmSync(join(tmp, name), { recursive: true, force: true });
        log(`清掉了上次残留的临时目录 ${name}`);
      } catch (error) {
        log(`清不掉上次残留的临时目录 ${name}：${error.message}`);
      }
    }
  } catch {
    // 临时目录不存在
  }

  if (cacheDir) {
    const cliCache = join(cacheDir, "cli");
    try {
      const files = readdirSync(cliCache);
      for (const name of files) {
        // 只清符合我们命名规则的下载包，不碰用户或其它模块放的文件
        if (!/^[A-Za-z0-9._-]+-[0-9A-Za-z._+-]+\.(zip|tar\.gz|tar\.xz|deb|files)(\.part)?$/.test(name)) continue;
        try {
          rmSync(join(cliCache, name), { force: true });
          log(`清掉了上次残留的安装包 ${name}`);
        } catch (error) {
          log(`清不掉上次残留的安装包 ${name}：${error.message}`);
        }
      }
    } catch {
      // 缓存目录不存在
    }
  }
}

/** 版本比较：按数字段比（1.2.0 > 1.0；1.0 和 1.0.0 算一样）。 */
function compareVersions(left, right) {
  const parts = (value) =>
    String(value)
      .split(/[^0-9]+/)
      .filter((part) => part !== "")
      .map(Number);
  const a = parts(left);
  const b = parts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function mbText(bytes) {
  return `${Math.ceil(bytes / (1024 * 1024))} MB`;
}

/** 主包之外可选的附加 .deb 列表；没有就 null。 */
function extraPackageList(entry) {
  return Array.isArray(entry.extraPackages) && entry.extraPackages.length > 0 ? entry.extraPackages : null;
}

function extraPackageBytes(entry) {
  const extras = extraPackageList(entry);
  if (!extras) return 0;
  return extras.reduce((sum, pkg) => sum + (Number.isSafeInteger(pkg?.bytes) ? pkg.bytes : 0), 0);
}

/** files 格式（1.7.4）的几个包加起来的大小。 */
function filesPackageBytes(entry) {
  if (!Array.isArray(entry.packages)) return 0;
  return entry.packages.reduce((sum, pkg) => sum + (Number.isSafeInteger(pkg?.bytes) ? pkg.bytes : 0), 0);
}

/** 这一次安装要下载的总字节数：主包 + 附加包（外加包按清单逐个核字节数，真实下载量就是这些之和）。 */
function entryDownloadBytes(entry) {
  if (entry.archive === "files") {
    const total = filesPackageBytes(entry) + extraPackageBytes(entry);
    return total > 0 ? total : (entry.downloadBytes ?? 0);
  }
  const extraBytes = extraPackageBytes(entry);
  if (extraBytes > 0) {
    const mainBytes = Number.isSafeInteger(entry.bytes) ? entry.bytes : (entry.downloadBytes ?? 0);
    return mainBytes + extraBytes;
  }
  return entry.downloadBytes ?? entry.bytes ?? 0;
}

/** 进度上报用的总字节：老工具照旧是 entry.bytes；带附加包的是主包 + 所有附加包的实际下载字节；files 格式是各包之和。 */
function entryProgressTotal(entry) {
  if (entry.archive === "files") return filesPackageBytes(entry) + extraPackageBytes(entry);
  if (extraPackageList(entry)) {
    return (entry.bytes ?? 0) + extraPackageBytes(entry);
  }
  return entry.bytes ?? 0;
}

/**
 * 空间预检：剩余空间不够「下载/解包峰值（含 data.tar 临时文件）+ 升级时旧目录占用 + 100 MB」就人话拒绝。
 * - 未声明 unpackPeakBytes 的老条目：峰值上界沿用 downloadBytes + installedBytes（与原行为一致）。
 * - 声明了 unpackPeakBytes 的 deb-pick 条目（如 pandoc）：生成器已按「解完即删 deb、data.tar 临时文件与取件并存」算出下载/解包阶段峰值上界，
 *   与 downloadBytes / installedBytes 取最大；升级时旧目录 dir 要到核对完才从 .old- 删掉，其真实字节（oldDirBytes）必须额外加上。
 * 附加包的下载字节也算在 downloadBytes 里。只读 statfs，不够时在下载前抛错（不产生任何下载流量）。
 */
function checkFreeSpace(targetDir, entry, statfsImpl, oldDirBytes = 0) {
  mkdirSync(targetDir, { recursive: true });
  const downloadBytes = entryDownloadBytes(entry);
  const installedBytes = entry.installedBytes ?? downloadBytes * 3;
  const unpackPeakBytes =
    Number.isSafeInteger(entry.unpackPeakBytes) && entry.unpackPeakBytes > 0 ? entry.unpackPeakBytes : (downloadBytes + installedBytes);
  const peakBeforeOld = Math.max(downloadBytes, unpackPeakBytes, installedBytes);
  const extraOld = Number.isSafeInteger(oldDirBytes) && oldDirBytes > 0 ? oldDirBytes : 0;
  const requiredBytes = peakBeforeOld + extraOld + EXTRA_FREE_BYTES;
  let stats;
  try {
    stats = statfsImpl(targetDir);
  } catch {
    // 某些特殊虚拟文件系统不支持 statfs 时不阻断
    return;
  }
  const availableBytes = Number(stats.bavail) * Number(stats.bsize);
  if (Number.isFinite(availableBytes) && availableBytes < requiredBytes) {
    // 带上的是设置页上看到的那个名字（按界面语言，cli/catalog-text.mjs）。
    const label = catalogText(entry, "displayName", entry.displayName ?? entry.name);
    throw new Error(t("cli.noFreeSpace", { available: mbText(availableBytes), name: label, required: mbText(requiredBytes) }));
  }
}

function archiveExtension(archiveType) {
  if (archiveType === "tar-gz-tree") return "tar.gz";
  if (archiveType === "tar-xz-pick") return "tar.xz";
  if (archiveType === "deb-pick") return "deb";
  if (archiveType === "files") return "files";
  return "zip";
}

/** 多包条目（deb-pick，curl 那种「设备上直接下 27 个官方 .deb」）：返回包数组；不是多包条目返回 null。 */
function packageList(entry) {
  if (entry.archive === "files") return null;
  return Array.isArray(entry.packages) && entry.packages.length > 0 ? entry.packages : null;
}

/** files 格式（1.7.4，SQLLine 那种「几个文件各自下载、各自落盘」）：返回包数组；不是 files 格式返回 null。 */
function filePackageList(entry) {
  if (entry.archive !== "files") return null;
  return Array.isArray(entry.packages) && entry.packages.length > 0 ? entry.packages : null;
}

function entryUrls(entry) {
  if (Array.isArray(entry.urls) && entry.urls.length > 0) return entry.urls;
  if (typeof entry.url === "string" && entry.url.length > 0) return [entry.url];
  return [];
}

/** 解析后的真实路径（安卓上 /data/user/0/<包名> 是指向 /data/data/<包名> 的链接）；还不存在就按原样。 */
function realOrGiven(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * 把引擎包里给这个工具自带的目录原样叠到 staging 上（1.6.8；Rust 的三个包装程序 + 最小 glibc 链接环境，都是普通文件，没有软链）。
 * bin/ 下的给可执行位——shell 函数用 -x 判断装没装。和官方包里的文件撞了名就报错，不悄悄盖掉。
 *
 * 不用 cpSync(…, { errorOnExist: true })：真机上它连「目标目录已经存在」都当冲突（staging 是解包时建的），报
 * 「Target already exists: cp returned EEXIST」——2026-12-15 统一真机验时安装 Rust 撞到的。这里自己逐项合并：
 * 目录缺了就建，文件撞名才报错。
 *
 * 外置 R 加的两处（1.7.0）：
 *   - 没有 bin/ 目录的工具（外置 R 的入口在 usr/lib/R/bin/exec/ 下，可执行位是包里带的）跳过「给 bin/ 下的可执行位」那一步。
 *     以前这里对没有 bin/ 的工具会直接抛 ENOENT，等于带附件的工具必须有 bin/。
 *   - 附件里名字以 .tmpl 结尾的文件是模板（文本）：落盘时去掉 .tmpl，把正文里的 {tool} / {home} 换成这个工具的目录和家
 *     （places；解析后的真实路径，和清单 env 里的写法同一个约定——engine/guard-rules.cjs 展开那两处用的也是解析后的路径）。
 *     有的配置只能写绝对路径——fontconfig 2.13.1 的 <dir> 不认相对路径，而工具目录在手机上的位置只有装的时候才知道。
 *     只对 .tmpl 做替换，别的文件原样拷。
 */
function copySupport(from, staging, name, places = {}) {
  if (!existsSync(from)) throw new Error(t("cli.supportMissing", { name }));
  const walk = (src, dst) => {
    mkdirSync(dst, { recursive: true });
    for (const item of readdirSync(src, { withFileTypes: true })) {
      const source = join(src, item.name);
      const isTemplate = !item.isDirectory() && item.name.endsWith(".tmpl");
      const target = isTemplate ? join(dst, item.name.slice(0, -".tmpl".length)) : join(dst, item.name);
      if (item.isDirectory()) {
        walk(source, target);
      } else if (item.isSymbolicLink()) {
        throw new Error(t("cli.supportSymlink", { path: source }));
      } else {
        if (existsSync(target)) throw new Error(t("cli.supportClash", { path: target }));
        if (isTemplate) {
          writeFileSync(
            target,
            readFileSync(source, "utf8").replaceAll("{tool}", places.tool ?? "{tool}").replaceAll("{home}", places.home ?? "{home}"),
          );
        } else {
          copyFileSync(source, target);
        }
        chmodSync(target, statSync(source).mode & 0o777);
      }
    }
  };
  walk(from, staging);
  const binDir = join(staging, "bin");
  if (existsSync(binDir)) {
    for (const item of readdirSync(binDir)) {
      const file = join(binDir, item);
      if (statSync(file).isFile()) chmodSync(file, 0o755);
    }
  }
}

/**
 * 往工具的家预置文件（1.7.x，清单条目的 homeSupport）。家目录不在 staging 里，原子切换之后才做。
 * 规矩：只补缺的文件，已经存在的一律不动（家是用户的地盘）；新建目录 0700、文件 0600；
 * *.tmpl 是模板（去掉后缀、展开 {tool} / {home}）；不跟软链；任何写失败只记日志、不让安装失败。
 * 返回是否找到了源目录（测试/日志用）。
 */
function copyHomeSupport(from, home, places, log) {
  if (!existsSync(from)) {
    log(`往工具的家预置文件：引擎包里没有这个目录（${from}），跳过`);
    return false;
  }
  /** 在 home 下面逐级确认 dirSegments 都是真目录（缺的按 0700 建）；经过软链或同名文件就跳过。 */
  const ensureHomeDirs = (dirSegments) => {
    let current = home;
    for (const segment of dirSegments) {
      current = join(current, segment);
      let stats = null;
      try {
        stats = lstatSync(current);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (stats === null) {
        mkdirSync(current, { mode: HOME_DIR_MODE });
        chmodSync(current, HOME_DIR_MODE);
      } else if (stats.isSymbolicLink()) {
        log(`往工具的家预置文件：路径经过了软链，跳过（${current}）`);
        return false;
      } else if (!stats.isDirectory()) {
        log(`往工具的家预置文件：要建目录但同名的不是目录，跳过（${current}）`);
        return false;
      }
    }
    return true;
  };
  const walk = (srcDir, relDir) => {
    let items;
    try {
      items = readdirSync(srcDir, { withFileTypes: true });
    } catch (error) {
      log(`往工具的家预置文件失败（读不了 ${srcDir}）：${error.message}`);
      return;
    }
    for (const item of items) {
      const source = join(srcDir, item.name);
      if (item.isSymbolicLink()) {
        log(`往工具的家预置文件：附件里有软链，跳过（${source}）`);
        continue;
      }
      const isTemplate = !item.isDirectory() && item.name.endsWith(".tmpl");
      const targetName = isTemplate ? item.name.slice(0, -".tmpl".length) : item.name;
      const rel = relDir ? `${relDir}/${targetName}` : targetName;
      const segments = rel.split("/");
      try {
        if (!ensureHomeDirs(segments.slice(0, -1))) continue;
        if (item.isDirectory()) {
          if (!ensureHomeDirs(segments)) continue;
          walk(source, rel);
          continue;
        }
        const target = join(home, rel);
        let exists = false;
        try {
          lstatSync(target);
          exists = true;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (exists) {
          log(`往工具的家预置文件：已经存在，保留不动（${rel}）`);
          continue;
        }
        if (isTemplate) {
          const content = readFileSync(source, "utf8")
            .replaceAll("{tool}", places.tool ?? "{tool}")
            .replaceAll("{home}", places.home ?? "{home}");
          writeFileSync(target, content, { mode: HOME_FILE_MODE });
        } else {
          copyFileSync(source, target);
        }
        chmodSync(target, HOME_FILE_MODE);
      } catch (error) {
        log(`往工具的家预置文件失败（${rel}）：${error.message}`);
      }
    }
  };
  walk(from, "");
  return true;
}

/** zip-single 取文件时给读取器的上限（它按这个防 zip 炸弹）。 */
const ZIP_LIMITS = { maxEntries: 64, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024 };

/** extract 从 jar 里取条目时给读取器的上限（jar 里条目多：sqlite-jdbc 有两百多个、sqlline 八百多个）。 */
const JAR_ZIP_LIMITS = { maxEntries: 20_000, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024 };

/** 文档模块的 zip 读取器给的 code → 回给设置页的词条（engine/i18n 的 cli.zip.*）。 */
const ZIP_PROBLEMS = {
  not_zip: (details) => t("cli.zip.notZip", details),
  bad_zip64: (details) => t("cli.zip.badZip64", details),
  truncated: (details) => t("cli.zip.truncated", details),
  bad_directory: (details) => t("cli.zip.badDirectory", details),
  too_many_entries: (details) => t("cli.zip.tooManyEntries", details),
  encrypted: (details) => t("cli.zip.encrypted", details),
  entry_too_large: (details) => t("cli.zip.entryTooLarge", details),
  total_too_large: (details) => t("cli.zip.totalTooLarge", details),
  bad_local_header: (details) => t("cli.zip.badLocalHeader", details),
  inflate_failed: (details) => t("cli.zip.inflateFailed", details),
  unsupported_method: (details) => t("cli.zip.unsupportedMethod", details),
};

/**
 * 文档模块的 zip 读取器（documents/zip.mjs）在安装这条路上抛的错。它的报错是给模型看的中文，那边不动；这里按它带的 code
 * 换成回给设置页的话：中文就是原来那一句（表里这几条的中文都是一个 {error}），英文按 code 另说。
 * 不是读取器抛的错（写盘、我们自己的「安装包里没有 X」）原样往外抛。[name] 是要取的那个条目。
 */
function zipProblem(error, name, limits = ZIP_LIMITS) {
  if (!(error instanceof ZipError)) return error;
  const details = { error: error.message, name, max: limits.maxEntries, limit: mbText(limits.maxEntryBytes) };
  const render = ZIP_PROBLEMS[error.code];
  // 表里缺了词条（test-i18n 会拦）也不能让设置页上少一句话：照用读取器那一句。
  return new Error((render ? render(details) : t("cli.zip.broken", details)) || error.message);
}

/**
 * files 格式的 extract（1.7.4）：所有文件已经落到 staging 后，从 staging/<jar> 里取出 entry 写到 staging/<dest>，
 * 并核对字节数和 sha256。条目不存在、对不上、jar 打不开都抛错，由外层整次回滚。
 */
function extractFromPackages(entry, staging) {
  const items = Array.isArray(entry.extract) ? entry.extract : [];
  for (const item of items) {
    const jarPath = join(staging, item.jar);
    let zip;
    try {
      zip = openZip(jarPath, JAR_ZIP_LIMITS);
    } catch (error) {
      throw zipProblem(error, item.entry, JAR_ZIP_LIMITS);
    }
    try {
      if (!zip.has(item.entry)) {
        throw new Error(t("cli.extractEntryMissing", { jar: item.jar, entry: item.entry }));
      }
      const data = zip.read(item.entry);
      if (!data) throw new Error(t("cli.extractEntryMissing", { jar: item.jar, entry: item.entry }));
      if (data.length !== item.bytes) {
        throw new Error(t("cli.extractSizeMismatch", { jar: item.jar, entry: item.entry, received: data.length, expected: item.bytes }));
      }
      const digest = createHash("sha256").update(data).digest("hex");
      if (digest !== item.sha256) {
        throw new Error(t("cli.extractChecksumMismatch", { jar: item.jar, entry: item.entry, digest }));
      }
      const target = join(staging, item.dest);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
      chmodSync(target, 0o644);
    } catch (error) {
      throw zipProblem(error, item.entry, JAR_ZIP_LIMITS);
    } finally {
      zip.close();
    }
  }
}

/** 按清单声明的 archive 类型解包到 staging。 */
async function unpackArchive(entry, archivePath, staging) {
  const archiveType = entry.archive ?? "zip-single";
  if (archiveType === "zip-single") {
    const safeEntry = sanitizeEntryPath(entry.entry);
    // 读取器的报错在这条路上换成回给设置页的话（zipProblem）：打开时抛的、取条目时抛的都算。
    let zip;
    try {
      zip = openZip(archivePath, ZIP_LIMITS);
    } catch (error) {
      throw zipProblem(error, safeEntry);
    }
    try {
      if (!zip.has(safeEntry)) {
        throw new Error(t("cli.archiveEntryMissing", { entry: safeEntry }));
      }
      const target = join(staging, entry.executable);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, zip.read(safeEntry));
      chmodSync(target, 0o755);
    } catch (error) {
      throw zipProblem(error, safeEntry);
    } finally {
      zip.close();
    }
    return;
  }
  if (archiveType === "tar-gz-tree") {
    await extractTarGzTree(archivePath, staging, {
      stripPrefix: entry.stripPrefix ?? "",
      // 清单可以按工具调高上限（SDK 这种装好几百 MB 的）；没写就是 extractTarGzTree 的默认 512 MiB / 30000 条。
      maxTotalBytes: entry.maxTotalBytes ?? undefined,
      maxEntries: entry.maxEntries ?? undefined,
    });
    return;
  }
  if (archiveType === "zip-tree") {
    // 官方包是一个 zip、里面是整棵目录树（Dart SDK）。exclude 是 glob（按去掉前缀之后的路径比），丢掉用不上的大文件。
    await extractZipTree(archivePath, staging, {
      stripPrefix: entry.stripPrefix ?? "",
      exclude: entry.exclude ?? [],
    });
    return;
  }
  if (archiveType === "tar-xz-pick") {
    await extractTarXzPick(archivePath, staging, entry.pick);
    return;
  }
  throw new Error(t("cli.archiveTypeUnsupported", { type: archiveType }));
}

/**
 * 装之前检查 requires（1.7.4）：被依赖的工具必须已装（注册表里有、入口文件在）而且没被停用。
 * 不满足就抛带中文原因的 Error，什么都不动（在 cleanStale、下载之前检查）。
 */
function checkRequires(entry, appDir) {
  if (!entry.requires) return;
  const requiredName = entry.requires;
  const requiredEntry = catalogEntry(requiredName);
  const requiredRecord = readRegistry(appDir)[requiredName];
  const requiredNormalized = requiredRecord ? normalizeRecord(requiredEntry, requiredRecord) : null;
  const requiredInstalled = Boolean(
    requiredNormalized &&
      requiredNormalized.executable &&
      existsSync(join(toolDir(appDir, requiredName), requiredNormalized.executable)),
  );
  const nameLabel = catalogText(entry, "displayName", entry.displayName ?? entry.name);
  const requiredLabel = catalogText(requiredEntry, "displayName", requiredEntry?.displayName ?? requiredName);
  if (!requiredInstalled) {
    throw new Error(t("cli.requiresMissing", { name: nameLabel, requires: requiredLabel }));
  }
  if (isDisabled(appDir, requiredName) || requiredNormalized.enabled === false) {
    throw new Error(t("cli.requiresDisabled", { name: nameLabel, requires: requiredLabel }));
  }
}

/**
 * 装一个清单里的工具。返回 { ok, name, version } 或抛错（带中文原因）。
 * 更新时多带 { updated: true, from, to }；清单版本比已装的旧时带 { catalogOlder: true, catalogVersion }。
 */
export async function installTool(
  name,
  {
    appDir,
    cacheDir,
    log = () => {},
    onProgress,
    downloadTimeoutMs,
    idleTimeoutMs,
    speedtestTimeoutMs,
    statfsImpl = statfsSync,
    fetchImpl = fetch,
  },
) {
  const entry = catalogEntry(name);
  if (!entry) {
    const names = listNames().join(t("cli.listSeparator"));
    throw new Error(t("cli.notInCatalogInstallOnly", { name, names }));
  }
  if (installing) {
    throw new Error(t("cli.anotherInstalling", { name: installing }));
  }
  // 清单里这几个可选字段不合规矩就在装之前拒绝（和清单校验同一个函数；非法值不带进安装流程）。
  validateCatalogEntryFields(entry);
  // requires 不满足（依赖的工具没装 / 被停用）也在这里拒绝，不动任何东西。
  checkRequires(entry, appDir);
  installing = entry.name;
  try {
    return await installOne(entry, {
      appDir,
      cacheDir,
      log,
      onProgress,
      totalTimeoutMs: resolveDownloadTimeoutMs(entry, downloadTimeoutMs),
      idleTimeoutMs: idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      speedtestTimeoutMs,
      statfsImpl,
      fetchImpl,
    });
  } finally {
    installing = null;
  }
}

async function installOne(
  entry,
  { appDir, cacheDir, log, onProgress, totalTimeoutMs, idleTimeoutMs, speedtestTimeoutMs, statfsImpl, fetchImpl },
) {
  cleanStale(appDir, cacheDir, log);
  // 同一组下载源在这一次安装里只测一次速（多包工具：外置 R 有 88 个包，不然要测 88×3 次，弱网下会耗光时限）。
  const speedtestCache = new Map();
  const dir = toolDir(appDir, entry.name);
  const home = homeDir(appDir, entry.name);
  const cliRoot = join(appDir, "files", "cli");
  const registry = readRegistry(appDir);
  const existingRecord = registry[entry.name];
  const installed = Boolean(existingRecord && existingRecord.executable && existsSync(join(dir, existingRecord.executable)));
  const progressTotal = entryProgressTotal(entry);

  // 已装版本与清单版本比较：同版本幂等返回 already，清单更旧不降级。
  // 所有 CLI 的版本、包和附件都钉死；内容指纹只用于完整性/来源核对，不触发“更新”或“附件修复”。
  if (installed) {
    const order = existingRecord.version ? compareVersions(entry.version, existingRecord.version) : 1;
    if (order === 0) {
      onProgress?.({ phase: "done", received: progressTotal, total: progressTotal });
      return { ok: true, name: entry.name, version: entry.version, already: true };
    }
    if (order < 0) {
      log(`清单里是 ${entry.version}，已装的是 ${existingRecord.version}，不降级`);
      onProgress?.({ phase: "done", received: progressTotal, total: progressTotal });
      return {
        ok: true,
        name: entry.name,
        version: existingRecord.version,
        catalogOlder: true,
        catalogVersion: entry.version,
      };
    }
  }

  const previousVersion = installed ? existingRecord.version : null;
  if (previousVersion) log(`安装 ${entry.name}：${previousVersion} → ${entry.version}`);

  // 空间预检：升级时旧目录（随后改名成 .old- 直到核对完才删）在解包期间仍占盘，把它的真实字节算进去。
  const oldDirBytes = existsSync(dir) ? directorySize(dir) : 0;
  checkFreeSpace(cliRoot, entry, statfsImpl, oldDirBytes);

  const staging = join(cliRoot, `.staging-${entry.name}-${process.pid}`);
  const ext = archiveExtension(entry.archive ?? "zip-single");
  const packages = packageList(entry);
  const filePackages = filePackageList(entry);
  const extraPackages = extraPackageList(entry) ?? [];
  const archive = packages || filePackages ? null : join(cacheDir, "cli", `${entry.name}-${entry.version}.${ext}.part`);
  const archives = packages || filePackages
    ? (packages ?? filePackages).map((_, index) => join(cacheDir, "cli", `${entry.name}-${entry.version}-${index}.${ext}.part`))
    : [];
  const extraArchives = extraPackages.map((_, index) =>
    join(cacheDir, "cli", `${entry.name}-${entry.version}-extra-${index}.${archiveExtension("deb-pick")}.part`),
  );
  removeDirectory(staging);
  mkdirSync(staging, { recursive: true });
  if (archive) rmSync(archive, { force: true });
  for (const file of archives) rmSync(file, { force: true });
  for (const file of extraArchives) rmSync(file, { force: true });

  try {
    // 1–2 多源下载并边下边算 sha256 校验
    onProgress?.({ phase: "download", received: 0, total: progressTotal });
    log(`下载 ${entry.name} ${entry.version}`);
    let downloadedBytes = 0;
    let sourceUrl = "";
    // 整次安装（主包 + 多包 + 附加包）共用同一个截止时间。
    const deadline = Date.now() + totalTimeoutMs;
    const timeoutError = () =>
      new Error(
        t("cli.downloadTimeout", {
          duration:
            totalTimeoutMs >= 1000
              ? t("cli.seconds", { n: Math.round(totalTimeoutMs / 1000) })
              : t("cli.millis", { ms: totalTimeoutMs }),
        }),
      );
    if (packages) {
      // 多包（deb-pick）：每个包各自一组多源地址、各自的字节数和 sha256，逐个下载校验；总时限是整次安装的。
      for (let index = 0; index < packages.length; index += 1) {
        const pkg = packages[index];
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw timeoutError();
        const done = downloadedBytes;
        const got = await downloadWithMirrors({
          urls: pkg.urls,
          dest: archives[index],
          expectedBytes: pkg.bytes,
          expectedSha256: pkg.sha256,
          onProgress: ({ received }) => onProgress?.({ phase: "download", received: done + received, total: progressTotal }),
          log,
          totalTimeoutMs: remainingMs,
          idleTimeoutMs,
          speedtestTimeoutMs,
          fetchImpl,
          speedtestCache,
        });
        downloadedBytes += got.bytes;
        sourceUrl = got.url;
      }
    } else if (filePackages) {
      // files 格式（1.7.4）：每个文件各自一组多源地址、自己的字节数和 sha256；共用测速缓存和截止时间。
      // 这里只下载到缓存；等所有主包和附加包都下完，再统一 verify / unpack（避免阶段在 download 和 unpack 之间来回跳）。
      for (let index = 0; index < filePackages.length; index += 1) {
        const pkg = filePackages[index];
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw timeoutError();
        const done = downloadedBytes;
        const got = await downloadWithMirrors({
          urls: pkg.urls,
          dest: archives[index],
          expectedBytes: pkg.bytes,
          expectedSha256: pkg.sha256,
          onProgress: ({ received }) => onProgress?.({ phase: "download", received: done + received, total: progressTotal }),
          log,
          totalTimeoutMs: remainingMs,
          idleTimeoutMs,
          speedtestTimeoutMs,
          fetchImpl,
          speedtestCache,
        });
        downloadedBytes += got.bytes;
        sourceUrl = got.url;
      }
    } else {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) throw timeoutError();
      const downloaded = await downloadWithMirrors({
        urls: entryUrls(entry),
        dest: archive,
        expectedBytes: entry.bytes,
        expectedSha256: entry.sha256,
        onProgress: ({ received }) => onProgress?.({ phase: "download", received, total: progressTotal }),
        log,
        totalTimeoutMs: remainingMs,
        idleTimeoutMs,
        speedtestTimeoutMs,
        fetchImpl,
        speedtestCache,
      });
      downloadedBytes = downloaded.bytes;
      sourceUrl = downloaded.url;
    }

    // 主包之外附加的 .deb（1.7.x，.NET SDK 的语言包 / OpenSSL / LaTeX 运行时）：用同一个多源下载、同一个测速缓存、
    // 同一个截止时间，逐个核字节数和 sha256。也先只下载；全部下载完成后再统一 verify / unpack。
    for (let index = 0; index < extraPackages.length; index += 1) {
      const pkg = extraPackages[index];
      const extraArchive = extraArchives[index];
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) throw timeoutError();
      const done = downloadedBytes;
      const got = await downloadWithMirrors({
        urls: pkg.urls,
        dest: extraArchive,
        expectedBytes: pkg.bytes,
        expectedSha256: pkg.sha256,
        onProgress: ({ received }) => onProgress?.({ phase: "download", received: done + received, total: progressTotal }),
        log,
        totalTimeoutMs: remainingMs,
        idleTimeoutMs,
        speedtestTimeoutMs,
        fetchImpl,
        speedtestCache,
      });
      downloadedBytes += got.bytes;
    }

    // 3 全部下载完成：统一 verify，再统一 unpack 到同一个 staging（安全检查原样生效；任何一步失败都往外抛，走原来的回滚）。
    onProgress?.({ phase: "verify", received: downloadedBytes, total: progressTotal });
    onProgress?.({ phase: "unpack", received: downloadedBytes, total: progressTotal });
    if (packages) {
      for (let index = 0; index < packages.length; index += 1) {
        try {
          await extractDebPick(archives[index], staging, packages[index].pick);
        } finally {
          // 解完一个 deb 立刻删这一个 deb（不论成功或失败都清掉当前包临时文件）：7 个包不再全部留到安装结束，
          // 降低解包峰值占用；失败重试会走正常流程重新下载缺失的 deb。外层 finally 再兜底清剩余未解的。
          rmSync(archives[index], { force: true });
        }
      }
    } else if (filePackages) {
      for (let index = 0; index < filePackages.length; index += 1) {
        const target = join(staging, filePackages[index].dest);
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(archives[index], target);
        chmodSync(target, 0o644);
      }
      extractFromPackages(entry, staging);
    } else {
      await unpackArchive(entry, archive, staging);
    }
    for (let index = 0; index < extraPackages.length; index += 1) {
      const extraArchive = extraArchives[index];
      try {
        await extractDebPick(extraArchive, staging, extraPackages[index].pick);
      } finally {
        rmSync(extraArchive, { force: true });
      }
    }

    // 3.5 工具自带的附件（1.6.8；Rust：三个包装程序 + 最小 glibc 链接环境；外置 R：locale 数据 + R 的 etc 配置 + fontconfig 配置模板）：叠到 staging 上。
    // 放在核对入口之前——Rust 的入口 bin/cargo-shim 就在附件里；也在原子切换之前，所以工具目录要么完整、要么不存在。
    // 模板里的 {tool} / {home}（外置 R 的 fonts.conf）：按最终位置算，不是 staging——staging 等下会改名成 dir。
    // 都从解析过的 App 目录往下拼（家目录要到装完才建，直接 realpath 它会拿到没解析的写法）。
    if (entry.support) {
      copySupport(join(import.meta.dirname, entry.support), staging, entry.support, {
        tool: join(realOrGiven(cliRoot), entry.name),
        home: join(realOrGiven(appDir), "files", "cli-home", entry.name),
      });
    }

    // 4 核对入口存在且非空
    const staged = join(staging, entry.executable);
    if (!existsSync(staged) || statSync(staged).size === 0) {
      throw new Error(t("cli.executableBroken"));
    }

    // 5 原子切换 + 6 注册表写后读回核对
    onProgress?.({ phase: "swap", received: downloadedBytes, total: progressTotal });
    mkdirSync(cliRoot, { recursive: true });
    const oldDir = join(cliRoot, `.old-${entry.name}`);
    removeDirectory(oldDir);
    if (existsSync(dir)) renameSync(dir, oldDir);

    // 升级时保留用户的 enabled 和 mode；新装用默认值
    const prevNormalized = existingRecord ? normalizeRecord(entry, existingRecord) : null;
    const nextEnabled = prevNormalized ? prevNormalized.enabled : true;
    const nextMode = prevNormalized ? prevNormalized.mode : (entry.modes ? (entry.defaultMode ?? entry.modes[0]) : null);

    try {
      renameSync(staging, dir);
      const next = readRegistry(appDir);
      next[entry.name] = {
        name: entry.name,
        version: entry.version,
        kind: entry.kind,
        executable: entry.executable,
        installedAt: new Date().toISOString(),
        sha256: entry.sha256,
        enabled: nextEnabled,
        mode: nextMode,
        skill: entry.skill ?? null,
      };
      writeRegistry(appDir, next);
      const check = readRegistry(appDir)[entry.name];
      if (!check || check.version !== entry.version || check.executable !== entry.executable || check.sha256 !== entry.sha256) {
        throw new Error(t("cli.registryWriteMismatch"));
      }
    } catch (error) {
      // 回滚：恢复旧目录和旧注册表
      removeDirectory(dir);
      if (existsSync(oldDir)) renameSync(oldDir, dir);
      try {
        writeRegistry(appDir, registry);
      } catch (restoreError) {
        log(`注册表没能写回原来的样子：${restoreError.message}`);
      }
      throw error;
    }

    // 核对通过后才删 .old-
    try {
      removeDirectory(oldDir);
    } catch (error) {
      log(`旧的 ${oldDir} 没删掉：${error.message}`);
    }

    // 家目录只在没有的时候建：更新时一律不动（保留登录凭据）。新建的是 0700；已经存在的家连权限也不动
    // （老工具升级时行为和以前一样，主会话审的时候收窄的）。
    if (!existsSync(home)) {
      mkdirSync(home, { recursive: true, mode: HOME_DIR_MODE });
      try {
        chmodSync(home, HOME_DIR_MODE);
      } catch (error) {
        log(`工具的家目录权限没改成 0700：${error.message}`);
      }
    }
    // 7.5 往工具的家预置缺的文件（1.7.x，清单的 homeSupport；例如 NuGet 的源配置）。放在原子切换之后：
    // 家不在 staging 里；只补缺、不覆盖已存在的（家是用户的地盘）；写失败只记日志，不让安装失败。
    if (entry.homeSupport) {
      try {
        copyHomeSupport(
          join(import.meta.dirname, entry.homeSupport),
          home,
          {
            tool: join(realOrGiven(cliRoot), entry.name),
            home: join(realOrGiven(appDir), "files", "cli-home", entry.name),
          },
          log,
        );
      } catch (error) {
        log(`往工具的家预置文件失败：${error.message}`);
      }
    }
    onProgress?.({ phase: "done", received: downloadedBytes, total: progressTotal });
    log(
      previousVersion
        ? `更新好了：${entry.name} ${previousVersion} → ${entry.version}`
        : `装好了：${entry.name} ${entry.version}`,
    );
    if (previousVersion) {
      return {
        ok: true,
        name: entry.name,
        version: entry.version,
        updated: true,
        from: previousVersion,
        to: entry.version,
        sourceUrl,
      };
    }
    return { ok: true, name: entry.name, version: entry.version, sourceUrl };
  } finally {
    // 无论成功或失败，立刻删下载包和 staging，手机不留垃圾
    if (archive) rmSync(archive, { force: true });
    for (const file of archives) rmSync(file, { force: true });
    for (const file of extraArchives) rmSync(file, { force: true });
    removeDirectory(staging);
  }
}

/**
 * 删一个工具：只删这个工具自己的程序目录、家目录、.disabled 标记和注册表那一条，并核对真的没了。
 * 不动工作区、不动会话、不动其它工具、不扫删各项目里 pip 装过的包。
 */
export function removeTool(name, { appDir, log = () => {} }) {
  const registry = readRegistry(appDir);
  const record = registry[name];
  const dir = toolDir(appDir, name);
  const home = homeDir(appDir, name);
  if (!record && !existsSync(dir)) throw new Error(t("cli.notInstalled", { name }));
  // 卸载保护（1.7.4）：清单里有工具 requires 这个工具、而且它还装着（注册表里有、目录在）——拒绝并说清先卸载谁。
  const dependents = CATALOG.filter(
    (other) => other && other.requires === name && Boolean(registry[other.name]) && existsSync(toolDir(appDir, other.name)),
  );
  if (dependents.length) {
    const targetEntry = catalogEntry(name);
    const targetLabel = catalogText(targetEntry, "displayName", targetEntry?.displayName ?? name);
    const labels = dependents.map((other) => catalogText(other, "displayName", other.displayName ?? other.name));
    const joined = labels.join(t("cli.listSeparator"));
    throw new Error(t("cli.removeBlocked", { name: targetLabel, dependents: joined }));
  }
  removeDirectory(dir);
  removeDirectory(home);
  setDisabled(appDir, name, false);
  const next = { ...registry };
  delete next[name];
  writeRegistry(appDir, next);
  if (existsSync(dir)) throw new Error(t("cli.dirNotRemoved", { path: dir }));
  if (readRegistry(appDir)[name]) throw new Error(t("cli.registryEntryNotRemoved"));
  log(`删掉了：${name}（程序目录、家目录和停用标记都清掉了）`);
  return { ok: true, name };
}

/** 清单里能装的名字（从 CATALOG 派生，不另写一份）。 */
export function listNames() {
  return CATALOG.map((entry) => entry.name);
}
