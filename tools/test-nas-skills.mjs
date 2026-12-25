#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  installBuiltinSkills,
  reconcileNasMcp,
  reconcileNasState,
  syncNasSkill,
} from "../engine/builtin-skills.mjs";
import { respond } from "../engine/cli/http.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "../engine/zcode-config.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const sourceSkill = join(engineDir, "skills", "nas");

function fixture(t, name) {
  const root = mkdtempSync(join(tmpdir(), `zcode-nas-${name}-`));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, home, target: join(home, ".zcode", "skills", "nas"), config: zcodeConfigPath(home) };
}

function writeConfig(home, value) {
  writeZcodeConfig(home, value);
  return readFileSync(zcodeConfigPath(home), "utf8");
}

function readConfig(home) {
  return JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
}

function seedAppSkill(home) {
  syncNasSkill({ home, engineDir, enabled: true });
  return join(home, ".zcode", "skills", "nas");
}

const expectedMcp = {
  type: "http",
  url: "http://192.168.1.5:8787/mcp",
  headers: { Authorization: "Bearer test-token" },
  timeoutMs: 90_000,
};

test("全量安装跳过 NAS 但退役清理照常；显式安装恢复 owner 与普通文件", (t) => {
  const { home, target } = fixture(t, "exclude");
  const retired = join(home, ".zcode", "skills", "android-cli");
  mkdirSync(retired, { recursive: true });
  writeFileSync(join(retired, "SKILL.md"), "retired");
  const installed = installBuiltinSkills({ home, engineDir, exclude: ["nas"] });
  assert.equal(installed.some((item) => item.name === "nas"), false);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(retired), false);
  const explicit = installBuiltinSkills({ home, engineDir, names: ["nas"] });
  assert.deepEqual(explicit.map((item) => item.name), ["nas"]);
  assert.equal(lstatSync(join(target, ".zcode-builtin-owner")).isSymbolicLink(), false);
  assert.ok(readFileSync(join(target, "SKILL.md")).equals(readFileSync(join(sourceSkill, "SKILL.md"))));
  assert.ok(readFileSync(join(target, ".zcode-builtin-owner")).equals(readFileSync(join(sourceSkill, ".zcode-builtin-owner"))));
});

test("开关闭环只清 config.skills 的精确 NAS 键，其它段与全局设置原样保留", (t) => {
  const { home, target } = fixture(t, "cycle");
  const skillPath = join(target, "SKILL.md");
  const otherPath = join(home, ".zcode", "skills", "other", "SKILL.md");
  const original = {
    skills: {
      enabled: true,
      roots: ["custom"],
      [skillPath]: { enable: false },
      [otherPath]: { enable: false },
      "nas": { enable: false },
    },
    skillOverrides: { [skillPath]: { enable: false } },
    skill: { [skillPath]: { enable: false } },
    auth: { token: "not-touched" },
  };
  writeConfig(home, original);
  const opened = syncNasSkill({ home, engineDir, enabled: true });
  assert.equal(opened.keptUserSkill, false);
  assert.equal(existsSync(target), true);
  const afterOpen = readConfig(home);
  assert.equal(Object.hasOwn(afterOpen.skills, skillPath), false);
  assert.equal(afterOpen.skills.enabled, true);
  assert.deepEqual(afterOpen.skills.roots, ["custom"]);
  assert.ok(afterOpen.skills[otherPath]);
  assert.ok(afterOpen.skills.nas);
  assert.deepEqual(afterOpen.skillOverrides, original.skillOverrides);
  assert.deepEqual(afterOpen.skill, original.skill);
  assert.deepEqual(afterOpen.auth, original.auth);

  writeConfig(home, { ...afterOpen, skills: { ...afterOpen.skills, [skillPath]: { enable: false } } });
  const closed = syncNasSkill({ home, engineDir, enabled: false });
  assert.equal(closed.changed, true);
  assert.equal(existsSync(target), false);
  assert.equal(Object.hasOwn(readConfig(home).skills, skillPath), false);
  // 目录已不存在但精确残留可清；完全无变化的关闭不创建新配置。
  const missingHome = fixture(t, "close-missing").home;
  syncNasSkill({ home: missingHome, engineDir, enabled: false });
  assert.equal(existsSync(zcodeConfigPath(missingHome)), false);
});

test("1.7.7 无 owner 但逐字节等于发布版的目录可删；用户改一个字节就完全不碰", (t) => {
  const legacy = fixture(t, "legacy");
  mkdirSync(legacy.target, { recursive: true });
  writeFileSync(join(legacy.target, "SKILL.md"), readFileSync(join(sourceSkill, "SKILL.md")));
  writeConfig(legacy.home, { skills: { [join(legacy.target, "SKILL.md")]: { enable: false } } });
  assert.equal(syncNasSkill({ home: legacy.home, engineDir, enabled: false }).changed, true);
  assert.equal(existsSync(legacy.target), false);

  const modified = fixture(t, "modified");
  const target = seedAppSkill(modified.home);
  const file = join(target, "SKILL.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n用户自己的补充\n`);
  const before = readFileSync(file);
  const configBefore = writeConfig(modified.home, { skills: { [join(target, "SKILL.md")]: { enable: false } } });
  const outcome = syncNasSkill({ home: modified.home, engineDir, enabled: false });
  assert.equal(outcome.keptUserSkill, true);
  assert.ok(before.equals(readFileSync(file)));
  assert.equal(readFileSync(modified.config, "utf8"), configBefore);
  const reopened = syncNasSkill({ home: modified.home, engineDir, enabled: true });
  assert.equal(reopened.keptUserSkill, true);
  assert.ok(before.equals(readFileSync(file)));
});

test("额外文件、目录软链、目标软链、普通文件和硬链都视为用户内容", (t) => {
  const extra = fixture(t, "extra");
  const target = seedAppSkill(extra.home);
  writeFileSync(join(target, "mine.md"), "mine");
  assert.equal(syncNasSkill({ home: extra.home, engineDir, enabled: false }).keptUserSkill, true);
  assert.equal(readFileSync(join(target, "mine.md"), "utf8"), "mine");

  const emptyDir = fixture(t, "empty-dir");
  const emptyTarget = seedAppSkill(emptyDir.home);
  mkdirSync(join(emptyTarget, "references", "mine"), { recursive: true });
  assert.equal(syncNasSkill({ home: emptyDir.home, engineDir, enabled: false }).keptUserSkill, true);
  assert.equal(existsSync(join(emptyTarget, "references", "mine")), true);

  const linked = fixture(t, "linked");
  const external = join(linked.root, "external");
  mkdirSync(external);
  writeFileSync(join(external, "sentinel.txt"), "safe");
  mkdirSync(join(linked.home, ".zcode", "skills"), { recursive: true });
  symlinkSync(external, linked.target, "dir");
  assert.equal(syncNasSkill({ home: linked.home, engineDir, enabled: false }).keptUserSkill, true);
  assert.equal(lstatSync(linked.target).isSymbolicLink(), true);
  assert.equal(readFileSync(join(external, "sentinel.txt"), "utf8"), "safe");

  const fileRoot = fixture(t, "plain-file");
  mkdirSync(join(fileRoot.home, ".zcode", "skills"), { recursive: true });
  writeFileSync(fileRoot.target, "user file");
  assert.equal(syncNasSkill({ home: fileRoot.home, engineDir, enabled: false }).keptUserSkill, true);
  assert.equal(readFileSync(fileRoot.target, "utf8"), "user file");

  const hard = fixture(t, "hardlink");
  const hardTarget = seedAppSkill(hard.home);
  const externalFile = join(hard.root, "shared.md");
  writeFileSync(externalFile, readFileSync(join(sourceSkill, "SKILL.md")));
  rmSync(join(hardTarget, "SKILL.md"));
  linkSync(externalFile, join(hardTarget, "SKILL.md"));
  assert.equal(syncNasSkill({ home: hard.home, engineDir, enabled: false }).keptUserSkill, true);
  assert.ok(readFileSync(externalFile).equals(readFileSync(join(sourceSkill, "SKILL.md"))));
});

test("父级目录软链拒绝，外部目录与配置都不动", (t) => {
  const { home, root } = fixture(t, "parent-link");
  const outside = join(root, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "sentinel"), "safe");
  mkdirSync(join(home, ".zcode"));
  symlinkSync(outside, join(home, ".zcode", "skills"), "dir");
  assert.throws(() => syncNasSkill({ home, engineDir, enabled: false }), /not a real directory/);
  assert.equal(readFileSync(join(outside, "sentinel"), "utf8"), "safe");
});

test("home 的 realpath 别名可清精确键，近似路径和其它 home 绝不动", (t) => {
  const { home, target } = fixture(t, "alias");
  seedAppSkill(home);
  const alias = join(home, "..", "home-alias");
  symlinkSync(home, alias, "dir");
  const realKey = join(target, "SKILL.md");
  const aliasKey = join(alias, ".zcode", "skills", "nas", "SKILL.md");
  const nearKey = join(home, ".zcode", "skills", "nas-copy", "SKILL.md");
  const otherHomeKey = join(home, "..", "other-home", ".zcode", "skills", "nas", "SKILL.md");
  writeConfig(home, {
    skills: {
      enabled: false,
      [realKey]: { enable: false },
      [aliasKey]: { enable: false },
      [nearKey]: { enable: false },
      [otherHomeKey]: { enable: false },
      "nas/SKILL.md": { enable: false },
    },
  });
  syncNasSkill({ home, engineDir, enabled: false });
  const skills = readConfig(home).skills;
  assert.equal(Object.hasOwn(skills, realKey), false);
  assert.equal(Object.hasOwn(skills, aliasKey), false);
  assert.equal(skills.enabled, false);
  assert.ok(skills[nearKey] && skills[otherHomeKey] && skills["nas/SKILL.md"]);
});

test("broken 配置在任何开关与 MCP 对账中都不写，也不删 App 技能", (t) => {
  const { home, target, config } = fixture(t, "broken");
  seedAppSkill(home);
  mkdirSync(join(config, ".."), { recursive: true });
  writeFileSync(config, '{"auth":"secret-marker","mcp":');
  const before = readFileSync(config);
  const skillBefore = readFileSync(join(target, "SKILL.md"));
  assert.throws(() => syncNasSkill({ home, engineDir, enabled: false }), /配置读不懂/);
  assert.throws(() => reconcileNasMcp({ home, active: false, expectedMcp }), /配置读不懂/);
  assert.ok(before.equals(readFileSync(config)));
  assert.ok(skillBefore.equals(readFileSync(join(target, "SKILL.md"))));
  for (const [tag, text] of [
    ["servers-string", JSON.stringify({ mcp: { servers: "bad" } })],
    ["servers-array", JSON.stringify({ mcp: { servers: [] } })],
    ["servers-number", JSON.stringify({ mcp: { servers: 7 } })],
    ["servers-boolean", JSON.stringify({ mcp: { servers: true } })],
    ["root-array", "[]"],
    ["root-null", "null"],
  ]) {
    const shaped = fixture(t, tag);
    seedAppSkill(shaped.home);
    mkdirSync(join(shaped.config, ".."), { recursive: true });
    writeFileSync(shaped.config, text);
    assert.throws(() => syncNasSkill({ home: shaped.home, engineDir, enabled: false }), /配置读不懂/);
    assert.equal(readFileSync(shaped.config, "utf8"), text);
  }
});

test("启动对账：开启补回、关闭真删、相同状态不重写、手动配置不接管", (t) => {
  const { home, target, config } = fixture(t, "reconcile");
  const other = { type: "http", url: "http://example.test/mcp" };
  writeConfig(home, { mcp: { servers: { other } }, permission: { allowedTools: ["x"] } });
  const opened = reconcileNasState({ home, engineDir, active: true, expectedMcp });
  assert.equal(opened.ok, true);
  assert.equal(existsSync(target), true);
  assert.deepEqual(readConfig(home).mcp.servers.nas, expectedMcp);
  assert.deepEqual(readConfig(home).mcp.servers.other, other);
  const stable = readFileSync(config, "utf8");
  reconcileNasState({ home, engineDir, active: true, expectedMcp });
  assert.equal(readFileSync(config, "utf8"), stable, "相同开启状态不能无意义重写");

  const closed = reconcileNasState({ home, engineDir, active: false, expectedMcp });
  assert.equal(closed.mcp.changed, true);
  assert.equal(existsSync(target), false);
  assert.equal(Object.hasOwn(readConfig(home).mcp.servers, "nas"), false);
  assert.deepEqual(readConfig(home).mcp.servers.other, other);
  assert.deepEqual(readConfig(home).permission, { allowedTools: ["x"] });

  const manual = { ...expectedMcp, url: "http://192.168.1.99:8787/mcp" };
  writeConfig(home, { mcp: { servers: { nas: manual } } });
  const before = readFileSync(config, "utf8");
  assert.equal(reconcileNasMcp({ home, active: false, expectedMcp }).changed, false);
  const kept = reconcileNasMcp({ home, active: true, expectedMcp });
  assert.equal(kept.keptManual, true);
  assert.equal(readFileSync(config, "utf8"), before);
  // 没配对（expectedMcp=null）时，同名条目一律视为旧手动配置。
  assert.equal(reconcileNasMcp({ home, active: false, expectedMcp: null }).changed, false);
  assert.equal(readFileSync(config, "utf8"), before);
});

test("首次配对（expectedMcp 为 null 或被 jsonObj 省略）且配置无 nas 时允许写入 nextMcp", async (t) => {
  const nextMcp = {
    type: "http",
    url: "http://192.168.1.20:8787/mcp",
    headers: { Authorization: "Bearer first-token" },
    timeoutMs: 90_000,
  };
  const other = { type: "http", url: "http://127.0.0.1:9999/mcp" };

  // 1) 全新 home，连 config.json 都不存在；显式传 expectedMcp: null。
  const fresh = fixture(t, "first-pair-empty");
  assert.equal(existsSync(fresh.config), false);
  const direct = reconcileNasState({
    home: fresh.home, engineDir, active: true, expectedMcp: null, nextMcp, strictManualConflict: true,
  });
  assert.equal(direct.ok, true);
  assert.deepEqual(direct.mcp, { changed: true, keptManual: false });
  assert.deepEqual(readConfig(fresh.home).mcp.servers.nas, nextMcp);
  assert.equal(existsSync(fresh.target), true);

  // 2) 已有其它 MCP 但没有 nas：Kotlin jsonObj 会省略 null 的 expectedMcp 键，走真实 HTTP /nas/state 验证线上载荷。
  const otherOnly = fixture(t, "first-pair-other");
  writeConfig(otherOnly.home, { mcp: { servers: { other } }, permission: { allowedTools: ["x"] } });
  const context = { home: otherOnly.home, engineDir, appDir: join(otherOnly.home, ".."), log: () => {} };
  const admin = "b".repeat(64);
  const reply = await respond(admin, {
    method: "POST",
    url: "/nas/state",
    authorization: `Bearer ${admin}`,
    body: JSON.stringify({ active: true, nextMcp }),
  }, context);
  assert.equal(reply.status, 200);
  assert.equal(reply.body.ok, true);
  assert.deepEqual(reply.body.mcp, { changed: true, keptManual: false });
  const after = readConfig(otherOnly.home);
  assert.deepEqual(after.mcp.servers.nas, nextMcp);
  assert.deepEqual(after.mcp.servers.other, other);
  assert.deepEqual(after.permission, { allowedTools: ["x"] });
  assert.equal(existsSync(otherOnly.target), true);

  // 3) 首配成功后 prefs 已落盘：active=true 且旧配对匹配时会把残留的 enabled:false 恢复为启用（原有语义不变）；
  // 随后再次以同一 nextMcp 开启才是完全幂等、不重写配置。
  writeConfig(otherOnly.home, { ...after, mcp: { servers: { ...after.mcp.servers, nas: { ...nextMcp, enabled: false } } } });
  const reenabled = reconcileNasState({ home: otherOnly.home, engineDir, active: true, expectedMcp: nextMcp, nextMcp });
  assert.equal(reenabled.mcp.changed, true);
  assert.deepEqual(readConfig(otherOnly.home).mcp.servers.nas, nextMcp);
  const stableText = readFileSync(otherOnly.config, "utf8");
  const idempotent = reconcileNasState({ home: otherOnly.home, engineDir, active: true, expectedMcp: nextMcp, nextMcp });
  assert.equal(idempotent.mcp.changed, false);
  assert.equal(readFileSync(otherOnly.config, "utf8"), stableText);
});

test("expectedMcp 为 null/省略但配置已有同名 nas 时仍按手动配置拒绝，不动配置和技能", async (t) => {
  const manualNas = {
    type: "http",
    url: "http://192.168.1.99:8787/mcp",
    headers: { Authorization: "Bearer manual-token" },
    timeoutMs: 90_000,
  };
  const nextMcp = {
    type: "http",
    url: "http://192.168.1.5:8787/mcp",
    headers: { Authorization: "Bearer new-token" },
    timeoutMs: 90_000,
  };
  const seeded = fixture(t, "first-pair-conflict");
  const target = seedAppSkill(seeded.home);
  writeConfig(seeded.home, { mcp: { servers: { nas: manualNas } } });
  const configBefore = readFileSync(seeded.config);
  const skillBefore = readFileSync(join(target, "SKILL.md"));
  const filesBefore = readdirSync(target).sort();

  assert.throws(
    () => reconcileNasState({ home: seeded.home, engineDir, active: true, expectedMcp: null, nextMcp, strictManualConflict: true }),
    /手动 nas MCP 配置/,
  );
  assert.throws(
    () => reconcileNasState({ home: seeded.home, engineDir, active: true, expectedMcp: undefined, nextMcp, strictManualConflict: true }),
    /手动 nas MCP 配置/,
  );
  assert.deepEqual(reconcileNasMcp({ home: seeded.home, active: true, expectedMcp: null, nextMcp }), { changed: false, keptManual: true });
  assert.equal(reconcileNasMcp({ home: seeded.home, active: false, expectedMcp: null }).changed, false);

  const context = { home: seeded.home, engineDir, appDir: join(seeded.home, ".."), log: () => {} };
  const admin = "c".repeat(64);
  for (const payload of [
    JSON.stringify({ active: true, nextMcp }),
    JSON.stringify({ active: true, expectedMcp: null, nextMcp }),
  ]) {
    const reply = await respond(admin, { method: "POST", url: "/nas/state", authorization: `Bearer ${admin}`, body: payload }, context);
    assert.equal(reply.status, 200);
    assert.equal(reply.body.ok, false);
    assert.match(reply.body.error, /手动 nas MCP 配置/);
  }

  assert.ok(configBefore.equals(readFileSync(seeded.config)));
  assert.ok(skillBefore.equals(readFileSync(join(target, "SKILL.md"))));
  assert.deepEqual(readdirSync(target).sort(), filesBefore);
  assert.deepEqual(readConfig(seeded.home).mcp.servers.nas, manualNas);
});

test("配置原子写失败时恢复 App 原目录；用户目录在 catch 中也不被误删", (t) => {
  const { home, target, config } = fixture(t, "rollback");
  seedAppSkill(home);
  writeConfig(home, {
    mcp: { servers: { nas: expectedMcp } },
    skills: { [join(target, "SKILL.md")]: { enable: false } },
  });
  const before = readFileSync(config);
  const skillBefore = readFileSync(join(target, "SKILL.md"));
  mkdirSync(`${config}.tmp`);
  assert.throws(() => reconcileNasState({ home, engineDir, active: false, expectedMcp }));
  assert.ok(before.equals(readFileSync(config)));
  assert.ok(skillBefore.equals(readFileSync(join(target, "SKILL.md"))));
  assert.equal(existsSync(join(home, ".zcode", "skill-backups", "nas-transaction-test")), false);

  const user = fixture(t, "rollback-user");
  const userTarget = seedAppSkill(user.home);
  writeFileSync(join(userTarget, "SKILL.md"), "user owned");
  writeConfig(user.home, { mcp: { servers: {} } });
  const userBefore = readFileSync(user.config);
  mkdirSync(`${user.config}.tmp`);
  assert.throws(() => reconcileNasState({ home: user.home, engineDir, active: true, expectedMcp }));
  assert.equal(readFileSync(join(userTarget, "SKILL.md"), "utf8"), "user owned");
  assert.ok(userBefore.equals(readFileSync(user.config)));
});

test("运行中 HTTP 管理端点保留鉴权、405、坏参数与 broken 失败语义", async (t) => {
  const { home, target, config } = fixture(t, "http");
  const context = { home, engineDir, appDir: join(home, ".."), log: () => {} };
  const admin = "a".repeat(64);
  const call = (authorization, method = "POST", body = JSON.stringify({ active: true, expectedMcp, nextMcp: expectedMcp })) =>
    respond(admin, { method, url: "/nas/state", authorization, body }, context);
  assert.equal((await call("Bearer wrong")).status, 401);
  assert.equal(existsSync(target), false);
  assert.equal((await call(`Bearer ${admin}`, "GET")).status, 405);
  assert.equal((await call(`Bearer ${admin}`, "POST", "{")).body.ok, false);
  assert.equal((await call(`Bearer ${admin}`, "POST", "{}")).body.ok, false);
  const opened = await call(`Bearer ${admin}`);
  assert.equal(opened.body.ok, true);
  assert.equal(existsSync(target), true);
  mkdirSync(join(config, ".."), { recursive: true });
  writeFileSync(config, "{broken");
  const before = readFileSync(config);
  const failed = await call(`Bearer ${admin}`, "POST", JSON.stringify({ active: false, expectedMcp }));
  assert.equal(failed.body.ok, false);
  assert.ok(failed.body.error);
  assert.ok(before.equals(readFileSync(config)));
  assert.equal(existsSync(target), true);
  assert.equal((await respond("", { method: "POST", url: "/nas/skill", body: "{}" }, context)).status, 503);
});

test("手动改过同名 nas 后关闭/忘记：App 的严格路径整次拒绝、不动配置与技能，不得出现“开关关了工具还在”", async (t) => {
  // 2026-12-25 复核发现：旧代码在这个分支回 keptManual:false，界面据此把开关写成关、把钥匙清掉，
  // 而手动 nas 条目还留在配置里，工具仍然可用；Android 单测的假后端写死 keptManual:true 所以没发现。
  const seeded = fixture(t, "manual-conflict-disable");
  const target = seedAppSkill(seeded.home);
  const manual = { ...expectedMcp, url: "http://192.168.1.99:8787/mcp" };
  writeConfig(seeded.home, { mcp: { servers: { nas: manual } }, permission: { allowedTools: ["x"] } });
  const configBefore = readFileSync(seeded.config);
  const skillBefore = readFileSync(join(target, "SKILL.md"));

  // 计划层：关闭方向遇到与当前配对不一致的同名条目，不删，并如实说明是手动配置。
  assert.deepEqual(reconcileNasMcp({ home: seeded.home, active: false, expectedMcp }), { changed: false, keptManual: true });

  // App 设置页走的是严格路径：必须在动技能目录之前整次拒绝，不能回 ok。
  const context = { home: seeded.home, engineDir, appDir: join(seeded.home, ".."), log: () => {} };
  const admin = "d".repeat(64);
  for (const payload of [
    JSON.stringify({ active: false, expectedMcp }),
    JSON.stringify({ active: false, expectedMcp: expectedMcp, nextMcp: expectedMcp }),
  ]) {
    const reply = await respond(admin, { method: "POST", url: "/nas/state", authorization: `Bearer ${admin}`, body: payload }, context);
    assert.equal(reply.status, 200);
    assert.equal(reply.body.ok, false, "关闭方向的手动冲突必须报错");
    assert.match(reply.body.error, /手动 nas MCP 配置/);
  }
  assert.ok(configBefore.equals(readFileSync(seeded.config)), "配置不得改动：手动 nas 条目原样保留");
  assert.ok(skillBefore.equals(readFileSync(join(target, "SKILL.md"))), "技能不得被移走：开关仍开着，技能要还在");
  assert.deepEqual(readdirSync(target).sort(), [".zcode-builtin-owner", "SKILL.md"]);

  // 反向约束：条目就是 App 当前配对时，关闭照旧真删（不误伤正常关闭）。
  const normal = fixture(t, "manual-conflict-normal-close");
  const normalTarget = seedAppSkill(normal.home);
  writeConfig(normal.home, { mcp: { servers: { nas: expectedMcp } } });
  const closed = reconcileNasState({ home: normal.home, engineDir, active: false, expectedMcp, strictManualConflict: true });
  assert.deepEqual(closed.mcp, { changed: true, keptManual: false });
  assert.equal(Object.hasOwn(readConfig(normal.home).mcp.servers, "nas"), false);
  assert.equal(existsSync(normalTarget), false);

  // 启动对账不是严格路径：不抛错，按关闭状态同步技能，并如实回报手动条目没删。
  const startup = reconcileNasState({ home: seeded.home, engineDir, active: false, expectedMcp });
  assert.equal(startup.ok, true);
  assert.deepEqual(startup.mcp, { changed: false, keptManual: true });
  assert.equal(existsSync(target), false, "启动对账按关闭状态移除 App 技能");
  assert.deepEqual(readConfig(seeded.home).mcp.servers.nas, manual, "启动对账也不删手动条目");
});
