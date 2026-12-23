// CLI 随行技能的同步、删除与启动对账（1.6.7，规格 2.5）。
//
// 源目录在引擎包内：engine/cli/skills/<技能名>/（不放 engine/skills/，避免被当成无条件内置技能）。
// 目标目录在用户技能目录：~/.zcode/skills/<技能名>/。
//
// 出现条件：工具「已装 且 开关开着」。
//   - 安装成功（注册表核对通过）且开着 → syncToolSkill
//   - 开关拨关 / 卸载（含清除坏记录） → removeToolSkill（删技能目录并清 config.json 里的覆盖残留；
//     源带 .zcode-builtin-owner 的新技能只删标记一致的 App 自有副本，用户同名内容和配置不动）
//   - 开关重新打开 → syncToolSkill
//   - 引擎启动对账 → syncCliToolSkills（老用户 1.6.6 已装的 libtv 缺 enabled/skill 字段时按开着处理，
//     自动同步出 cli-libtv，不动它的程序、家目录和注册表）
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { safeRemoveDirectory, syncDirectory } from "../builtin-skills.mjs";
import { readZcodeConfig, writeZcodeConfig } from "../zcode-config.mjs";
import { CATALOG, installedTools, isDisabled } from "./state.mjs";

const OVERRIDE_SECTIONS = ["skillOverrides", "skills", "skill"];

// 新增随行技能首次接管名字时，源目录带这个普通文件声明 App 所有权。
// 只有目标目录里的同名普通文件内容与源标记逐字节一致，才认作 App 自有副本；其余一律按用户内容保护。
const BUILTIN_OWNER_FILE = ".zcode-builtin-owner";
// 用户同名技能的备份放在 ~/.zcode/skills/ **外面**（<home>/.zcode/skill-backups/<skill>-user[-N]）：
// 放在技能扫描根里面会被技能加载器当成又一份同名 skill（用户备份 frontmatter name 也是 cli-pandoc）扫出来，
// 造成同名冲突、备份“复活”甚至盖过 App 技能。移出扫描根后用户内容一字节不改、也不会被扫描到。
const SKILL_BACKUP_ROOT_NAME = "skill-backups";

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function isSafeSkillName(skill) {
  if (typeof skill !== "string") return false;
  const trimmed = skill.trim();
  if (!trimmed || trimmed !== skill) return false;
  if (trimmed === "." || trimmed === ".." || trimmed.includes("..")) return false;
  if (/[\\/\0]/.test(trimmed)) return false;
  return true;
}

function normalizeConfigPath(filePath) {
  return String(filePath).replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "");
}

function tryRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

/**
 * 清理 ~/.zcode/cli/config.json 里指向 `<home>/.zcode/skills/<skill>/SKILL.md` 的残留覆盖条目。
 * 同时覆盖 skillOverrides、skills（上游设置页 skillsService.ts 实际落盘的键）与 skill（CLI schema 支持的键），
 * 保留其他技能与同段内无关配置（如 skills.roots / skills.enabled）；配置文件缺失或损坏时不写。
 */
/** 生成判断 config 键是否指向 `<home>/.zcode/skills/<skill>/SKILL.md` 的函数（覆盖 home 软链别名与正斜杠归一化）。 */
function makeSkillPathMatcher({ home, skill }) {
  const resolvedHome = resolve(home);
  const realHome = tryRealpath(resolvedHome);
  const candidates = new Set([
    normalizeConfigPath(join(home, ".zcode", "skills", skill, "SKILL.md")),
    normalizeConfigPath(join(resolvedHome, ".zcode", "skills", skill, "SKILL.md")),
  ]);
  if (realHome) {
    candidates.add(normalizeConfigPath(join(realHome, ".zcode", "skills", skill, "SKILL.md")));
  }
  const suffix = `/.zcode/skills/${skill}/SKILL.md`;
  return (key) => {
    const normalized = normalizeConfigPath(key);
    if (candidates.has(normalized)) return true;
    if (realHome && normalized.endsWith(suffix)) {
      const prefix = normalized.slice(0, normalized.length - suffix.length) || "/";
      const realPrefix = tryRealpath(prefix);
      if (realPrefix && normalizeConfigPath(realPrefix) === normalizeConfigPath(realHome)) {
        return true;
      }
    }
    return false;
  };
}

function clearSkillOverrides({ home, skill, log = () => {} }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "missing") return false;
  if (state === "broken" || !config) {
    log(`cli skill ${skill}: skipped cleaning config overrides (${reason || "broken config"})`);
    return false;
  }

  const matchesSkill = makeSkillPathMatcher({ home, skill });

  let changed = false;
  for (const section of OVERRIDE_SECTIONS) {
    const table = config[section];
    if (!isPlainObject(table)) continue;
    let sectionChanged = false;
    for (const key of Object.keys(table)) {
      if (matchesSkill(key)) {
        delete table[key];
        sectionChanged = true;
        changed = true;
      }
    }
    if (sectionChanged && Object.keys(table).length === 0) {
      delete config[section];
    }
  }

  if (!changed) return false;
  try {
    writeZcodeConfig(home, config);
    log(`cli skill ${skill}: cleaned config overrides`);
    return true;
  } catch (error) {
    log(`cli skill ${skill}: failed to write config while cleaning overrides: ${error && error.message ? error.message : error}`);
    return false;
  }
}

/** 读源目录的 owner 标记：必须是普通文件（lstat 不跟软链），不存在返回 null；其它读写异常抛出。 */
function readSourceOwnerMarker(source) {
  const marker = join(source, BUILTIN_OWNER_FILE);
  try {
    if (!lstatSync(marker).isFile()) return null;
    return readFileSync(marker);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
}

/** 调用方已确认 target 本身不是软链的真实目录：标记必须是普通文件且内容与源标记完全一致。 */
function hasMatchingOwnerMarker(target, sourceMarker) {
  const marker = join(target, BUILTIN_OWNER_FILE);
  try {
    if (!lstatSync(marker).isFile()) return false;
    return readFileSync(marker).equals(sourceMarker);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false;
    throw error;
  }
}

/** 不跟随软链判断路径是否被占用：悬空软链、普通文件、软链都占住备份名，不能被 rename 覆盖。 */
function pathExistsLstat(target) {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** 合并迁到同一个备份路径键的覆盖值：只要任一来源是禁用（enable:false 或布尔 false），合并结果保持禁用；其余保留已有值。 */
function mergeSkillConfigValue(existing, incoming) {
  const disabled = (v) => v === false || (isPlainObject(v) && v.enable === false);
  if (disabled(existing) || disabled(incoming)) {
    if (isPlainObject(existing) || isPlainObject(incoming)) {
      return { ...(isPlainObject(existing) ? existing : incoming), enable: false };
    }
    return false;
  }
  return existing;
}

/**
 * 用户原技能从 `~/.zcode/skills/<skill>` 搬去备份位置时，把 skillOverrides / skills / skill 三段里指向
 * 它 SKILL.md 路径的覆盖条目**原值迁移**到新备份路径（用户对该技能的 enable:false 语义跟着用户技能走），
 * 旧技能位置键删除——这样 App 随后装进 `~/.zcode/skills/<skill>` 的新技能不会被用户旧技能的「禁用」条目误禁。
 * 其它技能键与非路径配置（skills.enabled / skills.roots 等）一律不动。配置损坏或写失败时抛错（由调用方回滚目录改名）。
 */
function migrateSkillConfigPaths({ home, skill, toDir, log }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "missing") return false;
  if (state === "broken" || !config) {
    throw new Error(`cannot migrate skill overrides while config is broken (${reason || "broken config"})`);
  }
  const matchesSkill = makeSkillPathMatcher({ home, skill });
  const destKey = normalizeConfigPath(join(toDir, "SKILL.md"));
  let changed = false;
  for (const section of OVERRIDE_SECTIONS) {
    const table = config[section];
    if (!isPlainObject(table)) continue;
    const keys = Object.keys(table).filter((key) => matchesSkill(key));
    for (const key of keys) {
      const value = table[key];
      delete table[key];
      table[destKey] = Object.prototype.hasOwnProperty.call(table, destKey)
        ? mergeSkillConfigValue(table[destKey], value)
        : value;
      changed = true;
    }
    if (keys.length > 0 && Object.keys(table).length === 0) {
      delete config[section];
    }
  }
  if (!changed) return false;
  writeZcodeConfig(home, config);
  log(`cli skill ${skill}: migrated user skill overrides to backup path`);
  return true;
}

/**
 * 带 owner 标记的技能在同步前保护同名用户目标：
 * 目标不存在，或目标是带匹配标记的真实目录时不动；其余（普通目录、普通文件、软链、假标记、标记软链）
 * 一律用 rename 原样搬到**技能扫描根之外**的 `<home>/.zcode/skill-backups/<skill>-user[-N]`（软链只搬链接本身，不跟随），
 * 同时把用户旧路径上的 skillOverrides / skills / skill 覆盖迁移到备份路径（保持用户禁用语义、不误禁 App 技能）。
 * 发生接管时返回回滚凭据（含配置迁移前的快照），未接管返回 null。配置迁移写失败与后续 syncDirectory 失败共用同一套
 * rollbackPreservedUserSkill 回滚：把半成品清掉、原目录搬回原位、配置路径恢复到接管前。
 */
function preserveUserSkillBeforeFirstInstall(target, skill, sourceMarker, log, { home } = {}) {
  let targetStat = null;
  try {
    targetStat = lstatSync(target);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  if (targetStat.isDirectory() && hasMatchingOwnerMarker(target, sourceMarker)) return null;

  const homeRoot = home ? resolve(home) : dirname(dirname(dirname(resolve(target))));
  const backupRoot = join(homeRoot, ".zcode", SKILL_BACKUP_ROOT_NAME);
  if (pathExistsLstat(backupRoot)) {
    const rootStat = lstatSync(backupRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`skill backup root is not a real directory (${backupRoot})`);
    }
  }
  mkdirSync(backupRoot, { recursive: true });

  let backupName = `${skill}-user`;
  for (let index = 2; pathExistsLstat(join(backupRoot, backupName)); index += 1) {
    backupName = `${skill}-user-${index}`;
  }
  const backupPath = join(backupRoot, backupName);
  // 深拷贝快照：migrateSkillConfigPaths 会原地改 readZcodeConfig 返回的对象；只有 ok 状态的普通对象才允许回写。
  const before = readZcodeConfig(homeRoot);
  const configBefore = before.state === "ok" ? JSON.parse(JSON.stringify(before.config)) : null;
  const takeover = { target, backupPath, backupRoot, home: homeRoot, skill, configBefore, configWritten: false };

  try {
    renameSync(target, backupPath);
    if (!pathExistsLstat(backupPath) || pathExistsLstat(target)) {
      throw new Error(`could not preserve existing skill ${skill}`);
    }
    takeover.configWritten = migrateSkillConfigPaths({ home: homeRoot, skill, toDir: backupPath, log });
  } catch (error) {
    rollbackPreservedUserSkill(takeover, log);
    throw error;
  }
  log(`cli skill ${skill}: existing user target preserved outside skills root as ${SKILL_BACKUP_ROOT_NAME}/${backupName}`);
  return takeover;
}

/**
 * 首次接管后的统一回滚（配置迁移失败与目录同步失败共用）：
 * 1. 清掉原位上的同步半成品——takeover 非空保证用户原目录已被本次 rename 到 backupPath，target 上只可能是本次同步新建的内容，
 *    因此可安全清除（软链只 unlink 链接本身）；
 * 2. 把 backupPath 原样 rename 回 target（完整恢复原目录，不拷贝、不改权限/软链/标记），并确认 backupPath 不再残留；
 * 3. 若配置覆盖确实迁移写盘过，用接管前的配置快照写回 config.json（恢复原 SKILL.md 路径键与合并前的原值）；
 *    未写盘（含 config 原本损坏 / 不存在 / 无匹配键）时绝不动 config.json，一个字节都不改；
 * 4. 只在备份根为空时 rmdir 掉本次新建的空目录（已有其它备份时 ENOTEMPTY 跳过，绝不动已有备份）。
 * 返回是否全部恢复成功；任何一步失败都记日志并继续尝试其余步骤，绝不抛错盖住原始同步错误。
 */
function rollbackPreservedUserSkill({ target, backupPath, backupRoot, home, skill, configBefore, configWritten }, log) {
  let ok = true;
  try {
    let stat = null;
    try {
      stat = lstatSync(target);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    if (stat) {
      if (stat.isDirectory()) rmSync(target, { recursive: true, force: true });
      else unlinkSync(target); // 软链或普通文件：只删该目录项本身
    }
  } catch (error) {
    ok = false;
    log(`cli skill ${skill}: rollback could not remove partial target (${error && error.message ? error.message : error})`);
  }

  try {
    if (pathExistsLstat(backupPath)) renameSync(backupPath, target);
    if (!pathExistsLstat(target) || pathExistsLstat(backupPath)) {
      throw new Error("user skill directory was not restored to its original path");
    }
  } catch (error) {
    ok = false;
    log(`cli skill ${skill}: rollback could not move user directory back (${error && error.message ? error.message : error})`);
  }

  // 只删空目录：若备份根里已有用户更早的备份则 rmdirSync 报 ENOTEMPTY 跳过，绝不动已有备份。
  try { rmdirSync(backupRoot); } catch { /* 非空或已不存在都忽略 */ }

  if (configWritten && configBefore) {
    try {
      writeZcodeConfig(home, configBefore);
    } catch (error) {
      ok = false;
      log(`cli skill ${skill}: rollback could not restore skill config paths (${error && error.message ? error.message : error})`);
    }
  }
  return ok;
}

/**
 * removeToolSkill 的 owner 标记来源：server.mjs 调它时只传 home/skill（不带 engineDir），
 * 所以优先看传入 engineDir 的源目录，没有标记再回本模块随包自带的 cli/skills/<skill>/ 找。
 * 两处都没有标记的老工具返回 null，保持原有删除与清配置行为。
 */
function toolSkillOwnerMarker(skill, engineDir) {
  const roots = [];
  if (typeof engineDir === "string" && engineDir) roots.push(resolve(engineDir, "cli", "skills"));
  const bundledRoot = resolve(import.meta.dirname, "skills");
  if (!roots.includes(bundledRoot)) roots.push(bundledRoot);

  for (const root of roots) {
    const source = join(root, skill);
    if (dirname(source) !== root) continue;
    const marker = readSourceOwnerMarker(source);
    if (marker !== null) return marker;
  }
  return null;
}

/**
 * 把 `<engineDir>/cli/skills/<skill>/` 整棵目录镜像同步到 `<home>/.zcode/skills/<skill>/`。
 * 源目录缺失、参数非法或读写出错时不抛错，只记日志并返回 false；同步完成（新增、更新或本就最新）返回 true。
 * 源目录带有效 owner 标记时：目标无匹配标记先原样 rename 到扫描根外 `~/.zcode/skill-backups/<skill>-user[-N]` 并迁移覆盖配置路径再同步；
 * 首次接管后若同步失败，自动回滚：清掉半成品、把用户原目录完整搬回原位并恢复配置路径，返回 false；
 * 源目录不带 owner 标记的老技能保持原规则（目标是软链或普通文件时不动并返回 false）。
 */
export function syncToolSkill({ engineDir, home, skill, log = () => {} } = {}) {
  if (!engineDir || !home || !isSafeSkillName(skill)) {
    log(`cli skill ${String(skill ?? "")}: invalid arguments for sync`);
    return false;
  }
  const sourceRoot = resolve(engineDir, "cli", "skills");
  const source = join(sourceRoot, skill);
  if (dirname(source) !== sourceRoot) {
    log(`cli skill ${skill}: invalid source path`);
    return false;
  }

  let sourceStat;
  try {
    sourceStat = lstatSync(source);
  } catch {
    log(`cli skill ${skill}: source directory missing (${source})`);
    return false;
  }
  if (!sourceStat.isDirectory() || !existsSync(join(source, "SKILL.md"))) {
    log(`cli skill ${skill}: source directory invalid or missing SKILL.md (${source})`);
    return false;
  }

  const targetRoot = resolve(home, ".zcode", "skills");
  const target = join(targetRoot, skill);
  if (dirname(target) !== targetRoot) {
    log(`cli skill ${skill}: invalid target path`);
    return false;
  }

  let sourceMarker = null;
  try {
    sourceMarker = readSourceOwnerMarker(source);
  } catch (error) {
    log(`cli skill ${skill}: cannot read source owner marker, skipped: ${error && error.message ? error.message : error}`);
    return false;
  }

  let takeover = null;
  if (sourceMarker !== null) {
    try {
      takeover = preserveUserSkillBeforeFirstInstall(target, skill, sourceMarker, log, { home });
    } catch (error) {
      log(`cli skill ${skill}: failed to preserve existing target (${target}), skipped: ${error && error.message ? error.message : error}`);
      return false;
    }
  } else {
    try {
      const existing = lstatSync(target);
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        log(`cli skill ${skill}: target exists and is not a real directory (${target}), skipped`);
        return false;
      }
    } catch (error) {
      if (!error || error.code !== "ENOENT") {
        log(`cli skill ${skill}: cannot inspect target (${target}): ${error && error.message ? error.message : error}`);
        return false;
      }
    }
  }

  try {
    const changed = syncDirectory(source, target);
    log(`cli skill ${skill}: ${changed ? "synced" : "up to date"}`);
    return true;
  } catch (error) {
    if (takeover) {
      const rolledBack = rollbackPreservedUserSkill(takeover, log);
      log(`cli skill ${skill}: sync failed after first takeover, rollback ${rolledBack ? "succeeded" : "incomplete"}`);
    }
    log(`cli skill ${skill}: sync failed: ${error && error.message ? error.message : error}`);
    return false;
  }
}

/**
 * 删 `<home>/.zcode/skills/<skill>` 并清 `<home>/.zcode/cli/config.json` 中指向这个技能 `SKILL.md` 的覆盖残留。
 * 未带 owner 标记的老工具保持原规则（只删真正的目录本身，软链/普通文件不动，仍清覆盖残留）。
 * 带 owner 标记的技能只删「真实目录且含内容完全一致的普通标记文件」的 App 自有副本；
 * 用户目录、普通文件、软链、错误/软链标记一律不删，也不清 clearSkillOverrides。
 * 只要删了目录或清了配置残留就返回 true；否则返回 false。不抛错。
 */
export function removeToolSkill({ home, engineDir, skill, log = () => {} } = {}) {
  if (!home || !isSafeSkillName(skill)) {
    log(`cli skill ${String(skill ?? "")}: invalid arguments for remove`);
    return false;
  }
  const targetRoot = resolve(home, ".zcode", "skills");
  const target = join(targetRoot, skill);
  if (dirname(target) !== targetRoot) {
    log(`cli skill ${skill}: invalid target path`);
    return false;
  }

  let sourceMarker = null;
  try {
    sourceMarker = toolSkillOwnerMarker(skill, engineDir);
  } catch (error) {
    log(`cli skill ${skill}: cannot inspect source owner marker, left untouched: ${error && error.message ? error.message : error}`);
    return false;
  }

  if (sourceMarker !== null) {
    try {
      let stat = null;
      try {
        stat = lstatSync(target);
      } catch (error) {
        if (!error || error.code !== "ENOENT") throw error;
      }
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory() || !hasMatchingOwnerMarker(target, sourceMarker)) {
        log(`cli skill ${skill}: target is not an App-owned skill directory (${target}), left untouched`);
        return false;
      }
      let dirRemoved = false;
      if (safeRemoveDirectory(target, { removeSymlink: false })) {
        dirRemoved = true;
        log(`cli skill ${skill}: removed`);
      }
      const overrideRemoved = clearSkillOverrides({ home, skill, log });
      return dirRemoved || overrideRemoved;
    } catch (error) {
      log(`cli skill ${skill}: remove failed: ${error && error.message ? error.message : error}`);
      return false;
    }
  }

  let dirRemoved = false;
  try {
    let stat = null;
    try {
      stat = lstatSync(target);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        log(`cli skill ${skill}: target is not a directory (${target}), left untouched`);
      } else if (safeRemoveDirectory(target, { removeSymlink: false })) {
        dirRemoved = true;
        log(`cli skill ${skill}: removed`);
      }
    }
  } catch (error) {
    log(`cli skill ${skill}: remove failed: ${error && error.message ? error.message : error}`);
  }

  const overrideRemoved = clearSkillOverrides({ home, skill, log });
  return dirRemoved || overrideRemoved;
}

/** 收集清单里声明了随行技能的 (toolName, skillName) 列表（以 CATALOG 为准）。 */
function managedToolSkills() {
  const pairs = [];
  for (const entry of CATALOG) {
    if (!entry || typeof entry.name !== "string") continue;
    if (typeof entry.skill === "string" && isSafeSkillName(entry.skill)) {
      pairs.push({ name: entry.name, skill: entry.skill });
    }
  }
  return pairs;
}

/**
 * 按清单对账全部 CLI 随行技能（引擎启动时调用一次）：
 *   - 已装且开关开着（!broken && enabled && !isDisabled） → 同步最新版
 *     （老用户 1.6.6 已装的 libtv 缺 enabled / skill 字段，state.mjs 归一化为 enabled: true，
 *     按开着处理并同步 cli-libtv，不动它的程序、家目录和注册表）
 *   - 已装但关着、或没装（含坏记录 broken: true） → 有残留就删并清 config.json 里的覆盖残留；
 *     带 owner 标记的技能只删 App 自有副本，用户同名目录 / 文件 / 软链 / 错误标记和配置原样保留
 * 返回 { synced: string[], removed: string[] }。
 */
export function syncCliToolSkills({ appDir, engineDir, home, log = () => {} } = {}) {
  const synced = [];
  const removed = [];
  if (!appDir || !engineDir || !home) {
    log("cli skills reconcile: missing appDir / engineDir / home, skipped");
    return { synced, removed };
  }

  let installed = [];
  try {
    installed = installedTools(appDir);
  } catch (error) {
    log(`cli skills reconcile: failed to read installed tools: ${error && error.message ? error.message : error}`);
    return { synced, removed };
  }

  const installedByName = new Map(installed.map((tool) => [tool.name, tool]));
  const isActive = (name) => {
    const tool = installedByName.get(name);
    if (!tool || tool.broken) return false; // 没装，或注册表坏记录（入口文件不在）
    if (isDisabled(appDir, name)) return false; // 停用标记文件存在
    return tool.enabled !== false;
  };

  const pairs = managedToolSkills();
  const activeSkills = new Set();

  for (const { name, skill } of pairs) {
    if (!isActive(name)) continue;
    activeSkills.add(skill);
    if (syncToolSkill({ engineDir, home, skill, log })) {
      synced.push(skill);
    }
  }

  for (const { skill } of pairs) {
    if (activeSkills.has(skill)) continue;
    if (removeToolSkill({ home, engineDir, skill, log })) {
      removed.push(skill);
    }
  }

  return { synced, removed };
}
