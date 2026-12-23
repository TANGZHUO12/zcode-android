// 外置工具调内置命令（`zc-tool builtin <命令> …`，1.7.4）的唯一来源：放行哪些命令、每个命令固定带什么环境。
//
// 这张表由 engine/guard-rules.cjs 懒加载：展开 {app} / {engine} / {native} / {cache} 后写进规则文件的
// cliPolicy.builtin.<命令>.env。原生入口（tools/native/zctool.cjs 编出来的 libzctool.so）只认规则文件里的值，
// 不从这里读；规则文件缺这一项时失败关闭（126），不回退到入口里自带的默认表。
//
// 只放行第一批十个（用户 2026-12-18 定）：make、git、node、jq、rg、tree、patch、zip、xz、7zz。
// 第二批（bash、go、gofmt、java 系、cc/tcc/ar/ranlib/zc-run）和只有 shell 函数的（zc、aapt2、d8、apksigner、
// gradle、kotlinc、pnpm、sqlite3、go-run、go-test、cmake、ctest、ninja）一律不放行，改由模型转递（写在技能里）。
//
// 必须知道的三件事（不是缺陷）：
//   1. 内置子进程跑的是**整机护栏**（rw 含 App 目录和 Download，能读引擎、别的项目），比外置工具自己的窄权限宽。
//   2. 白名单**不是隔离**：放行 make / node 之后，它们的子孙照样能按 PATH 或绝对路径执行 files/bin 里任何程序。
//   3. builtin **不改工具进程的 PATH**：工具必须显式调入口——cli_run 起的进程里 PATH 没有 files/bin，
//      要写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`。
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** 只放行第一批十个；顺序和 zc-tool 的报错里列的一样。 */
export const BUILTIN_COMMANDS = ["make", "git", "node", "jq", "rg", "tree", "patch", "zip", "xz", "7zz"];

/** 十个命令共用的 PATH（files/bin 在前，系统的在后）。 */
const BIN_PATH = "{app}/files/bin:/system/bin:/system/xbin";

/**
 * 命令名 → 固定 env。值里只认 {app}（App 数据目录）、{engine}（引擎目录）、{native}（安装库目录）、
 * {cache}（<app>/cache）四种占位符，由 guard-rules.cjs 展开后写进规则文件。
 * make 的 ZCODE_GCC_FLAGS 依赖设备上 files/gcc 的实际位置，不写死在这里，由 builtinGccFlags() 现算。
 */
export const BUILTIN_ENV = {
  make: {
    PATH: BIN_PATH,
    HOME: "{cache}/builtin/make/home",
    TMPDIR: "{cache}/builtin/make/tmp",
  },
  git: {
    PATH: BIN_PATH,
    // 隔离空家：绝不读用户的 ~/.gitconfig / ~/.git-credentials（files/home 里有那些，也绝不指过去）。
    HOME: "{cache}/builtin/git/home",
    TMPDIR: "{cache}/builtin/git/tmp",
    GIT_EXEC_PATH: "{app}/files/bin",
    GIT_TEMPLATE_DIR: "{engine}/git-core/templates",
    ZCODE_BASH: "{app}/files/bin/bash",
    ZCODE_NODE_BIN: "{native}/libdshnode.so",
    ZCODE_ENGINE_DIR: "{engine}",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    // 钩子默认不跑：全局 core.hooksPath 指到安装包里的空目录（和 engine/git-tools.mjs 的 NO_HOOKS_DIR 同一个）。
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "{engine}/git-core/no-hooks",
    GIT_TERMINAL_PROMPT: "0",
    // 固定提交身份：和 engine/git-tools.mjs 的 DEFAULT_CONFIG 默认值一致。
    GIT_AUTHOR_NAME: "涂鸦zcode",
    GIT_AUTHOR_EMAIL: "zcode@localhost",
    GIT_COMMITTER_NAME: "涂鸦zcode",
    GIT_COMMITTER_EMAIL: "zcode@localhost",
  },
  node: {
    PATH: BIN_PATH,
    HOME: "{cache}/builtin/node/home",
    TMPDIR: "{cache}/builtin/node/tmp",
    // 不带 NODE_OPTIONS / NODE_PATH / NODE_EXTRA_CA_CERTS。
  },
  jq: {
    PATH: BIN_PATH,
  },
  rg: {
    PATH: BIN_PATH,
  },
  tree: {
    PATH: BIN_PATH,
  },
  patch: {
    PATH: BIN_PATH,
    TMPDIR: "{cache}/builtin/patch/tmp",
  },
  zip: {
    PATH: BIN_PATH,
    TMPDIR: "{cache}/builtin/zip/tmp",
  },
  xz: {
    PATH: BIN_PATH,
    TMPDIR: "{cache}/builtin/xz/tmp",
  },
  "7zz": {
    PATH: BIN_PATH,
    TMPDIR: "{cache}/builtin/7zz/tmp",
    HOME: "{cache}/builtin/7zz/home",
  },
};

/**
 * 规则表里的 env 不许出现的危险变量名（表里出现就是规则写错，guard-rules 抛 CatalogError，原生入口也硬拒）。
 * 和启动器那套 envNameForbidden 不是同一份：这里 PATH / HOME / TMPDIR / ZCODE_ENGINE_DIR / ZCODE_GCC_FLAGS
 * 是这张表合法的固定配置；危险的是加载器（LD_*）、glibc 的查找路径、护栏/启动器自己的变量族、Node / Python /
 * pip / 证书的行为开关。按名字整段比、区分大小写；名字正好就是前缀本身（"LD_"、"PYTHON"）也算。
 */
const FORBIDDEN_EXACT = new Set([
  "GCONV_PATH", "LOCPATH", "NLSPATH", "HOSTALIASES", "GLIBC_TUNABLES",
  "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "BASH_ENV", "ENV",
]);
const FORBIDDEN_FAMILIES = ["LD_", "ZC_", "ZCODE_GUARD_", "PYTHON", "PIP_", "SSL_CERT_"];

/** env 变量名是不是危险名（表里不许出现）。 */
export function isForbiddenBuiltinEnvName(name) {
  if (typeof name !== "string" || name.length === 0) return true;
  if (FORBIDDEN_EXACT.has(name)) return true;
  return FORBIDDEN_FAMILIES.some((prefix) => name.startsWith(prefix));
}

/** 展开 {app} / {engine} / {native} / {cache}；不认识的占位符留给调用方校验（会剩下花括号）。 */
export function expandBuiltinEnv(template, roots) {
  if (typeof template !== "string") return template;
  return template
    .replaceAll("{app}", roots.appDir)
    .replaceAll("{engine}", roots.engineDir)
    .replaceAll("{native}", roots.nativeDir)
    .replaceAll("{cache}", roots.cacheDir);
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Makefile 用的 GCC 固定参数（5 个路径参数 + 默认 -mandroid-version-min=29，和 engine/gcc-tools.mjs 的 ZCODE_GCC_FLAGS 同式）：
 * 数据根优先取 files/gcc/current 稳定视图（无效也不回落旧 marker）；旧安装没有 current 时再按
 * ZCODE_GCC_HOME / ZCODE_GCC_ROOT（有效才用）→ files/run/gcc-home → files/gcc/<版本>/ 里 mtime 最新的；
 * 根里必须有 lib/gcc/aarch64-linux-android/16。算不出来返回 null（规则里不写这一项，不写空值）。
 * [files] 是 files 根目录（builtin 用 <app>/files；gcc-tools 用与 zc_gcc_files 同式的路径）。
 */
export function builtinGccFlagsForFiles(files, env = {}) {
  try {
    let root = "";
    const currentLink = join(files, "gcc", "current");
    let currentExists = false;
    try {
      lstatSync(currentLink);
      currentExists = true;
    } catch {
      currentExists = false;
    }
    if (currentExists) {
      if (!isDirectory(join(currentLink, "lib", "gcc", "aarch64-linux-android", "16"))) return null;
      root = currentLink;
    } else {
      const gccHome = typeof env.ZCODE_GCC_HOME === "string" ? env.ZCODE_GCC_HOME : "";
      const gccRoot = typeof env.ZCODE_GCC_ROOT === "string" ? env.ZCODE_GCC_ROOT : "";
      if (gccHome && isDirectory(join(gccHome, "lib", "gcc", "aarch64-linux-android", "16"))) {
        root = gccHome;
      } else if (gccRoot && isDirectory(join(gccRoot, "lib", "gcc", "aarch64-linux-android", "16"))) {
        root = gccRoot;
      } else {
        try {
          root = readFileSync(join(files, "run", "gcc-home"), "utf8").replace(/[\r\n]+$/, "");
        } catch {
          root = "";
        }
      }
    }
    if (!root) {
      let bestName = null;
      let bestTime = -Infinity;
      let entries = [];
      try {
        entries = readdirSync(join(files, "gcc"), { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "current") continue;
        const candidate = join(files, "gcc", entry.name);
        let info;
        try {
          info = statSync(candidate);
        } catch {
          continue;
        }
        if (!info.isDirectory()) continue;
        // 和 zctool.c 的 cc_newest_gcc_dir 同一个排序：mtime 大的优先，相同再按名字大的优先。
        if (bestName === null || info.mtimeMs > bestTime || (info.mtimeMs === bestTime && entry.name > bestName)) {
          bestName = entry.name;
          bestTime = info.mtimeMs;
        }
      }
      if (bestName) root = join(files, "gcc", bestName);
    }
    if (!root) return null;
    const lib16 = join(root, "lib", "gcc", "aarch64-linux-android", "16");
    if (!isDirectory(lib16)) return null;
    const flags = `-B${files}/bin/ -B${lib16}/ --sysroot=${root}/sysroot`
      + ` -isystem ${root}/aarch64-linux-android/include/c++/16`
      + ` -isystem ${root}/aarch64-linux-android/include/c++/16/aarch64-linux-android`
      + ` -mandroid-version-min=29`;
    if (Buffer.byteLength(flags, "utf8") > 1024 || /[\u0000-\u001f\u007f]/.test(flags)) return null;
    return flags;
  } catch {
    return null;
  }
}

export function builtinGccFlags(appDir, env = {}) {
  return builtinGccFlagsForFiles(join(appDir, "files"), env);
}
