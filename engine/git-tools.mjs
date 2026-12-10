// 真 git（1.6.2）的启动准备和升级迁移。引擎启动时、服务端起来之前调一次 prepareGitTools()（见 main.mjs）。
//
// 这个进程（引擎自己）没有装文件护栏，所以这里能写 ~/.gitconfig、~/.git-credentials 和 ZCode 自己的配置；
// 模型那边的进程是写不进 ZCode 配置里那几处的（配置目录对模型只读 / 受保护），所以「清掉旧的 MCP 登记」只能在
// 这里做——不能指望模型或者界面去做。
//
// 升级之后必须直接是好的（用户 2026-12-10 定），所以这里管三件迁移：
//   1. 旧版本（到 1.6.1）把 isomorphic-git 的九个 git_* 工具登记成了一个 MCP 服务，写在 ~/.zcode/cli/config.json 的
//      mcp.servers.zcode_git 里，免确认清单里还有 mcp__zcode_git__*。1.6.2 起这套工具整个退役；不清理的话，
//      老用户升级后每次开会话都会去起一个已经不存在的服务、然后报连接失败。所以每次启动都把这一条和它的免确认项删掉
//      （已经没有了就什么都不写）。这条登记是 App 自己的一部分（每版启动时都会重写的），不是用户数据，直接删；
//      别的内容（用户自己加的 MCP、别处的免确认项）一个不动。
//   2. 旧设计把令牌存在 ~/.zcode/git-credentials.json；真 git 用的是 ~/.git-credentials（credential.helper=store）。
//      把旧的迁过来，用户不用重填；迁完把旧文件删掉（令牌不留两份）。
//      这一条碰的是用户数据，不丢是底线：先写新文件、读回来核对，才删旧文件；旧文件里有一条迁不过去，旧文件原样不动。
//   3. 默认配置：init.defaultBranch、core.quotepath、credential.helper 三项，用户没设过才写（设过的不动）。
//   4. 钩子默认不跑：全局 core.hooksPath 指到安装包里的空目录（理由见 NO_HOOKS_DIR 的注释和后端自己的钩子做法）。
//
// 测试：node tools/test-git-tools.cjs
import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { disallowTools } from "./allowlist.mjs";

/** 引擎目录 git-core/ 里要能执行的脚本（解出来是只读的 0644）。两个手写的入口 + git 自带的三个。 */
export const EXECUTABLES = ["git-remote-https", "git-remote-http", "git-submodule", "git-sh-setup", "git-sh-i18n"];

/** 旧的那个 MCP 服务的名字（engine/git/register.mjs 用的），和它的工具在免确认清单里的前缀。 */
export const LEGACY_MCP_SERVER = "zcode_git";
export const LEGACY_ALLOWED_PREFIX = "mcp__zcode_git__";

/** 旧的令牌文件和新的一样，都在主目录下。 */
export const legacyCredentialsFile = (home) => join(home, ".zcode", "git-credentials.json");
export const credentialsFile = (home) => join(home, ".git-credentials");

/** 用户没设过才写的默认配置。safe.directory=* 不在这里：安卓上所有文件都是同一个用户的，git 的「可疑属主」检查
 *  根本不会触发，没有必要去关掉一道安全检查。 */
export const DEFAULT_CONFIG = [
  ["init.defaultBranch", "main"],
  ["core.quotepath", "false"],
  ["credential.helper", "store"],
  // 提交者身份：安卓上没有系统用户信息（getpwuid 拿不到），不配的话所有提交都会失败；
  // 而且 2026-12-10 在小米上实测过：没配身份时 clone 写 HEAD 的引用日志会走到「自动探测身份」那条路、直接段错误。
  // 用户自己设过的（user.name / user.email）一个字都不动。
  ["user.name", "涂鸦zcode"],
  ["user.email", "zcode@localhost"],
];

/**
 * 钩子默认不跑：把全局的 core.hooksPath 指到安装包里这个空目录（engine/git-core/no-hooks）。
 * 和后端自己的做法一致——项目里的钩子要用户信任之后才执行（workspace-hook-trust-evaluation.ts 的 pending_trust 不放行），
 * 而 git 的钩子是 git 自己 execve 的，护栏的命令文本检查看不到内容。要用某个仓库的钩子，在那个仓库里
 * `git config core.hooksPath .git/hooks`（写入那个仓库自己的配置，只影响它一个）。
 * 用户自己设过 core.hooksPath 的，一个字都不动。
 */
export const NO_HOOKS_DIR = ["git-core", "no-hooks"];
export const HOOKS_PATH_KEY = "core.hooksPath";

function readJson(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 令牌里出现 URL 的保留字符时编码一下（git 的 store 也这么做）。 */
function encode(value) {
  return encodeURIComponent(String(value));
}

/**
 * 从旧的令牌文件里算出该往 ~/.git-credentials 里加的行。纯函数，不碰文件。
 * 旧的格式：{ "github.com": { "username": "…", "password": "token" } }，键也可以写成 "用户名@主机"。
 * 没写 username 时按旧工具自己的惯例补（GitHub 是 x-access-token，Gitee 是 oauth2）。
 * 已经在 newLines 里的（同一个主机、同一个用户）不再加。旧文件没有或者读不出来返回 []。
 */
export function credentialsToMigrate(oldJson, newLines) {
  if (!oldJson || typeof oldJson !== "object" || Array.isArray(oldJson)) return [];
  // 新文件里已有的：一行一个 https://用户:令牌@主机。按「主机 + 用户」认，已经有了就不再加。
  const existing = new Set();
  for (const line of newLines) {
    try {
      const parsed = new URL(line.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") existing.add(`${parsed.host}/${decodeURIComponent(parsed.username)}`);
    } catch {
      // 认不出来的一行不管（不是我们写的格式，原样留着）
    }
  }
  const lines = [];
  for (const [key, entry] of Object.entries(oldJson)) {
    if (!entry || typeof entry !== "object" || typeof entry.password !== "string" || entry.password === "") continue;
    const at = key.lastIndexOf("@");
    const host = at >= 0 ? key.slice(at + 1) : key;
    const userFromKey = at >= 0 ? key.slice(0, at) : "";
    if (!/^[A-Za-z0-9.\-\[\]:]+$/.test(host)) continue; // 不像主机名的一律不动
    const fallback = /(^|\.)github\.com$/.test(host) ? "x-access-token" : /(^|\.)gitee\.com$/.test(host) ? "oauth2" : "";
    const username = typeof entry.username === "string" && entry.username ? entry.username : userFromKey || fallback;
    if (existing.has(`${host}/${username}`)) continue;
    lines.push(`https://${encode(username)}:${encode(entry.password)}@${host}`);
  }
  return lines;
}

/**
 * 把 ~/.zcode/cli/config.json 里旧的那个 MCP 服务和它的免确认项删掉。已经是干净的就不写文件。
 * 返回 true 表示改了。
 */
export function removeLegacyMcp(file) {
  const config = readJson(file);
  if (!config) return false;
  let changed = false;
  const servers = config.mcp && typeof config.mcp === "object" ? config.mcp.servers : null;
  if (servers && Object.prototype.hasOwnProperty.call(servers, LEGACY_MCP_SERVER)) {
    delete servers[LEGACY_MCP_SERVER];
    changed = true;
  }
  const permission = config.permission;
  const allowed = permission && Array.isArray(permission.allowedTools) ? permission.allowedTools : [];
  if (allowed.some((name) => typeof name === "string" && name.startsWith(LEGACY_ALLOWED_PREFIX))) {
    disallowTools(config, allowed.filter((name) => typeof name === "string" && name.startsWith(LEGACY_ALLOWED_PREFIX)));
    changed = true;
  }
  if (!changed) return false;
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2));
  renameSync(tmp, file);
  return true;
}

/**
 * 迁移令牌：把旧文件里的条目并进 ~/.git-credentials，成功后删掉旧文件。
 * 新文件里已有的行原样保留（它是 git 自己写的，一行一个 https://用户:令牌@主机）。
 *
 * 不丢数据是底线，所以顺序是：写新文件 → 读回来核对 → 才删旧文件。
 * - 旧文件里有一条迁不过去（主机名不像主机名、或者口令是空的）：那里面可能有用户还要用的东西，旧文件原样不动，一条都不迁。
 * - 新文件写完读回来和预期不一样：把新文件恢复成写之前的样子，旧文件不动。
 * 返回迁了几条（0 = 没迁）。
 */
export function migrateCredentials(home) {
  const legacy = legacyCredentialsFile(home);
  if (!existsSync(legacy)) return 0;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(legacy, "utf8"));
  } catch {
    return 0; // 旧文件读不懂：留着它，别把用户的东西弄丢
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return 0;
  // 旧文件里的每一条都得迁得过去，否则一条都不迁（半份令牌比没有更难发现问题）。
  const names = Object.keys(parsed);
  const wanted = credentialsToMigrate(parsed, []);
  const usable = names.filter((key) => {
    const entry = parsed[key];
    return entry && typeof entry === "object" && typeof entry.password === "string" && entry.password !== "";
  });
  if (usable.length !== wanted.length) return 0;
  if (!wanted.length) {
    // 里面一条能用的令牌都没有（空的，或者条目都没有口令）：没有东西可丢，旧文件删掉就行。
    try {
      unlinkSync(legacy);
    } catch {
      // 删不掉也不影响使用
    }
    return 0;
  }
  const target = credentialsFile(home);
  const before = existsSync(target) ? readFileSync(target) : null;
  const current = before ? before.toString("utf8").split("\n").filter((line) => line.trim() !== "") : [];
  const lines = credentialsToMigrate(parsed, current);
  if (!lines.length) {
    // 都已经在新文件里了：旧文件里没有新文件没有的东西，删掉旧文件（不留两份）。
    try {
      unlinkSync(legacy);
    } catch {
      // 删不掉也不影响使用
    }
    return 0;
  }
  const expected = [...current, ...lines];
  const tmp = `${target}.tmp`;
  try {
    writeFileSync(tmp, `${expected.join("\n")}\n`, { mode: 0o600 });
    renameSync(tmp, target);
    const written = readFileSync(target, "utf8").split("\n").filter((line) => line.trim() !== "");
    if (written.length !== expected.length || written.some((line, index) => line !== expected[index])) {
      throw new Error("写进去的和读回来的不一样");
    }
  } catch (error) {
    // 新文件没写成：恢复成写之前的样子，旧文件留着（下次启动会再试）。
    try {
      if (before === null) {
        if (existsSync(target)) unlinkSync(target);
      } else {
        writeFileSync(target, before);
      }
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // 恢复也失败：那就更不能删旧文件了
    }
    throw error;
  }
  try {
    unlinkSync(legacy);
  } catch {
    // 删不掉旧文件不影响使用（下次启动会再试；那时代码看到「都已经在新文件里了」会再删一次）
  }
  return lines.length;
}

/** 默认配置：用户没设过才写。git 自己读写 .gitconfig 最靠得住，所以直接调它。 */
export function ensureDefaultConfig(home, engineDir) {
  const done = [];
  const defaults = [...DEFAULT_CONFIG];
  if (engineDir) defaults.push([HOOKS_PATH_KEY, join(engineDir, ...NO_HOOKS_DIR)]);
  for (const [key, value] of defaults) {
    const has = spawnSync("git", ["config", "--global", "--get", key], { encoding: "utf8", env: { ...process.env, HOME: home } });
    if (has.status === 0) continue;
    const set = spawnSync("git", ["config", "--global", key, value], { encoding: "utf8", env: { ...process.env, HOME: home } });
    if (set.status === 0) done.push(key);
  }
  return done;
}

/** 引擎启动时调：脚本补执行位、清旧的 MCP 登记、迁令牌、补默认配置。任何一步出问题都只记一行，不影响启动。 */
export function prepareGitTools({ home, engineDir, log = () => {} }) {
  const core = join(engineDir, "git-core");
  for (const name of EXECUTABLES) {
    const file = join(core, name);
    if (!existsSync(file)) {
      log(`git-core 里缺 ${name}`);
      continue;
    }
    try {
      chmodSync(file, 0o755);
    } catch (error) {
      log(`给 ${name} 补执行位失败：${error.message}`);
    }
  }
  try {
    if (removeLegacyMcp(join(home, ".zcode", "cli", "config.json"))) log("旧版本的 zcode_git MCP 登记已清掉");
  } catch (error) {
    log(`清理旧的 zcode_git 登记失败：${error.message}`);
  }
  try {
    const moved = migrateCredentials(home);
    if (moved) log(`旧版本存的 git 令牌已迁移 ${moved} 条`);
  } catch (error) {
    log(`迁移 git 令牌失败：${error.message}`);
  }
  try {
    const set = ensureDefaultConfig(home, engineDir);
    if (set.length) log(`默认 git 配置已补：${set.join("，")}`);
  } catch (error) {
    log(`写默认 git 配置失败：${error.message}`);
  }
}
