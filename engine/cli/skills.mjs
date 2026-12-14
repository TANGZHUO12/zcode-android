// CLI 随行技能的同步、删除与启动对账（1.6.7，规格 2.5）。
//
// 源目录在引擎包内：engine/cli/skills/<技能名>/（不放 engine/skills/，避免被当成无条件内置技能）。
// 目标目录在用户技能目录：~/.zcode/skills/<技能名>/。
//
// 出现条件：工具「已装 且 开关开着」。
//   - 安装成功（注册表核对通过）且开着 → syncToolSkill
//   - 开关拨关 / 卸载（含清除坏记录） → removeToolSkill（删技能目录并清 config.json 里的覆盖残留）
//   - 开关重新打开 → syncToolSkill
//   - 引擎启动对账 → syncCliToolSkills（老用户 1.6.6 已装的 libtv 缺 enabled/skill 字段时按开着处理，
//     自动同步出 cli-libtv，不动它的程序、家目录和注册表）
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { safeRemoveDirectory, syncDirectory } from "../builtin-skills.mjs";
import { readZcodeConfig, writeZcodeConfig } from "../zcode-config.mjs";
import { CATALOG, installedTools, isDisabled } from "./state.mjs";

const OVERRIDE_SECTIONS = ["skillOverrides", "skills", "skill"];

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
function clearSkillOverrides({ home, skill, log = () => {} }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "missing") return false;
  if (state === "broken" || !config) {
    log(`cli skill ${skill}: skipped cleaning config overrides (${reason || "broken config"})`);
    return false;
  }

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

  const matchesSkill = (key) => {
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

/**
 * 把 `<engineDir>/cli/skills/<skill>/` 整棵目录镜像同步到 `<home>/.zcode/skills/<skill>/`。
 * 源目录缺失、参数非法、目标不是目录（如软链或普通文件）或读写出错时不抛错，只记日志并返回 false。
 * 同步完成（新增、更新或本就最新）返回 true。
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

  try {
    const changed = syncDirectory(source, target);
    log(`cli skill ${skill}: ${changed ? "synced" : "up to date"}`);
    return true;
  } catch (error) {
    log(`cli skill ${skill}: sync failed: ${error && error.message ? error.message : error}`);
    return false;
  }
}

/**
 * 删 `<home>/.zcode/skills/<skill>`（只删真正的目录本身；不是目录、是软链的一律不动），
 * 并清 `<home>/.zcode/cli/config.json` 中指向这个技能 `SKILL.md` 的覆盖残留。
 * 只要删了目录或清了配置残留就返回 true；否则返回 false。不抛错。
 */
export function removeToolSkill({ home, skill, log = () => {} } = {}) {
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
 *   - 已装但关着、或没装（含坏记录 broken: true） → 有残留就删并清 config.json 里的覆盖残留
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
    if (removeToolSkill({ home, skill, log })) {
      removed.push(skill);
    }
  }

  return { synced, removed };
}
