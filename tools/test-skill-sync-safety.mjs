#!/usr/bin/env node
// 技能同步安全专项测试：syncDirectory 软链 / 非普通文件防护、首次接管失败的目录与配置回滚、备份在扫描根外。
//
//   node tools/test-skill-sync-safety.mjs
//
// 全部文件系统操作都在系统临时目录里进行（独立假 home / 假 engineDir），绝不碰真实 ~/.zcode、不联网、不碰设备。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const engineDir = resolve(__dirname, "..", "engine");
const { installBuiltinSkills, syncDirectory } = await import(join(engineDir, "builtin-skills.mjs"));
const { syncToolSkill, removeToolSkill } = await import(join(engineDir, "cli", "skills.mjs"));

const OWNER_FILE = ".zcode-builtin-owner";
const root = realpathSync(mkdtempSync(join(tmpdir(), "zcode-skill-sync-safety-")));
let passed = 0;

function test(name, body) {
  try {
    body();
    passed++;
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  } finally {
    // 权限注入测试留下的 0o000 目录若失败在断言阶段，兜底恢复权限保证临时目录能清干净。
    restorePermissiveDirs(root);
  }
}

function restorePermissiveDirs(dir) {
  let entries;
  try {
    chmodSync(dir, 0o755);
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      restorePermissiveDirs(join(dir, entry.name));
    }
  }
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

function mkdirp(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeConfig(home, value) {
  const file = join(home, ".zcode", "cli", "config.json");
  mkdirp(dirname(file));
  // 与 engine/zcode-config.mjs 的 writeZcodeConfig 格式完全一致，方便逐字节比较回滚前后的配置文件。
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
  return file;
}

function readConfigText(home) {
  return readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8");
}

function skillBackupsRoot(home) {
  return join(home, ".zcode", "skill-backups");
}

function makeFakeHome(name) {
  const home = join(root, name, "home");
  mkdirp(home);
  return home;
}

/** 在临时目录里造一份带 owner 标记的假 engine，技能源来自 engine/cli/skills/<skill>（可加额外子目录）。 */
function makeMarkedCliEngine(name, skill = "cli-pandoc") {
  const fakeEngine = join(root, name, "engine");
  const dst = join(fakeEngine, "cli", "skills", skill);
  cpSync(join(engineDir, "cli", "skills", skill), dst, { recursive: true });
  assert.ok(lstatSync(join(dst, OWNER_FILE)).isFile(), "测试源必须带普通文件的 owner 标记");
  return fakeEngine;
}

function makeMarkedBuiltinEngine(name, skill = "yq") {
  const fakeEngine = join(root, name, "engine");
  const dst = join(fakeEngine, "skills", skill);
  mkdirp(join(fakeEngine, "skills"));
  cpSync(join(engineDir, "skills", skill), dst, { recursive: true });
  assert.ok(lstatSync(join(dst, OWNER_FILE)).isFile(), "内置源必须带普通文件的 owner 标记");
  return fakeEngine;
}

/** 给目录树拍快照：{ 相对路径: { kind: 'dir'|'file'|'symlink', content?: Buffer 的 hex, target?: string } }，用于验证完整恢复。 */
function snapshotTree(base) {
  const out = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const rel = relative(base, full);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        out[rel] = { kind: "symlink", target: readlinkSync(full) };
      } else if (stat.isDirectory()) {
        out[rel] = { kind: "dir" };
        walk(full);
      } else {
        out[rel] = { kind: "file", hex: readFileSync(full).toString("hex") };
      }
    }
  };
  if (lstatOrNull(base)) walk(base);
  return out;
}

let seedSeq = 0;
function seedRichUserSkill(dir, label) {
  mkdirp(join(dir, "references", "nested"));
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${label}\ndescription: 用户自己的同名技能\n---\n用户正文 ${label}\n`);
  writeFileSync(join(dir, "references", "nested", "mine.md"), `用户私有参考 ${label} \n第二行`);
  writeFileSync(join(dir, "binary.dat"), Buffer.from([0x00, 0x7f, 0xff, 0xfe, 0x0a]));
  // 外部目标放到扫描根之外，避免出现在 readdirSync(skillsDir) 的断言里。
  const external = mkdirp(join(root, "seed-external", `${label}-${++seedSeq}`));
  writeFileSync(join(external, "precious.txt"), `外部受保护内容-${label}`);
  symlinkSync(join(external, "precious.txt"), join(dir, "references", "link-to-external.txt"));
  return external;
}

function makeFifo(path) {
  const candidates = ["/usr/bin/mkfifo", "/bin/mkfifo", "mkfifo"];
  let lastError = null;
  for (const bin of candidates) {
    try {
      execFileSync(bin, [path]);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("mkfifo unavailable");
}

function scanSkillEntries(skillsDir) {
  if (!existsSync(skillsDir)) return [];
  const found = [];
  for (const entry of readdirSync(skillsDir)) {
    const full = join(skillsDir, entry);
    const skillMd = join(full, "SKILL.md");
    if (!existsSync(skillMd)) continue;
    const text = readFileSync(skillMd, "utf8");
    const m = text.match(/^name:\s*([^\r\n]+)/m);
    found.push({ dir: full, name: m ? m[1].trim() : entry });
  }
  return found;
}

const PROTECTED_BYTES = Buffer.concat([
  Buffer.from("PROTECTED-SECRET-FILE-绝对不能被技能同步改写\n", "utf8"),
  Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x01]),
]);

try {
  test("正确 marker 的 App 内置技能（yq）目标中 SKILL.md 软链到受保护文件：sync 后受保护文件字节不变，原位换成普通文件", () => {
    const home = makeFakeHome("builtin-symlink-skill-md");
    const target = join(home, ".zcode", "skills", "yq");
    installBuiltinSkills({ home, engineDir, names: ["yq"] });

    const protectedFile = join(home, "protected", "secret.bin");
    mkdirp(dirname(protectedFile));
    writeFileSync(protectedFile, PROTECTED_BYTES);

    const skillMd = join(target, "SKILL.md");
    unlinkSync(skillMd);
    symlinkSync(protectedFile, skillMd);

    // 再放两个源里没有的软链（一个指向受保护文件、一个指向不存在的悬空目标）：prune 只删链接本身。
    const unwantedLink = join(target, "unwanted-link.md");
    symlinkSync(protectedFile, unwantedLink);
    const danglingLink = join(target, "dangling-link.md");
    const danglingTarget = join(home, "protected", "must-never-be-created.md");
    symlinkSync(danglingTarget, danglingLink);

    const result = installBuiltinSkills({ home, engineDir, names: ["yq"] });
    assert.equal(result.length, 1);
    assert.equal(result[0].changed, true, "软链替换成普通文件应当记为 changed");

    assert.ok(readFileSync(protectedFile).equals(PROTECTED_BYTES), "软链指向的受保护文件字节一个都不能变");
    assert.equal(existsSync(danglingTarget), false, "悬空软链也不能被跟随写出目标文件");
    assert.equal(lstatOrNull(unwantedLink), null, "多余软链链接本身被 prune 清掉");
    assert.equal(lstatOrNull(danglingLink), null, "多余悬空软链链接本身被 prune 清掉");

    const st = lstatSync(skillMd);
    assert.equal(st.isSymbolicLink(), false, "SKILL.md 位置不能再是软链");
    assert.equal(st.isFile(), true, "SKILL.md 必须是普通文件");
    assert.equal(readFileSync(skillMd, "utf8"), readFileSync(join(engineDir, "skills", "yq", "SKILL.md"), "utf8"));
    assert.equal(lstatSync(target).isSymbolicLink(), false);
  });

  test("正确 marker 的 App 随行技能（cli-pandoc）SKILL.md 软链与硬链到受保护文件：受保护文件字节均不变", () => {
    for (const mode of ["symlink", "hardlink"]) {
      const fakeEngine = makeMarkedCliEngine(`cli-skillmd-${mode}`);
      const home = makeFakeHome(`cli-skillmd-${mode}`);
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);

      const protectedFile = join(home, "protected", `secret-${mode}.bin`);
      mkdirp(dirname(protectedFile));
      writeFileSync(protectedFile, PROTECTED_BYTES);

      const target = join(home, ".zcode", "skills", "cli-pandoc");
      const skillMd = join(target, "SKILL.md");
      unlinkSync(skillMd);
      if (mode === "symlink") symlinkSync(protectedFile, skillMd);
      else linkSync(protectedFile, skillMd); // 硬链共享 inode：不同内容覆盖也不能改到受保护 inode

      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);
      assert.ok(readFileSync(protectedFile).equals(PROTECTED_BYTES), `${mode}：受保护文件字节不变`);
      assert.equal(lstatSync(skillMd).isSymbolicLink(), false);
      assert.equal(readFileSync(skillMd, "utf8"), readFileSync(join(fakeEngine, "cli", "skills", "cli-pandoc", "SKILL.md"), "utf8"));
      assert.deepEqual(readdirSync(join(home, ".zcode", "skills")), ["cli-pandoc"], "带正确 marker 的正常更新不产生用户备份");
    }
  });

  test("目录软链拒绝：syncDirectory 的目标根软链、子目录父级软链一律抛错，绝不穿过软链写外部目录", () => {
    const base = join(root, "dir-symlink-cases");
    const src = mkdirp(join(base, "src"));
    writeFileSync(join(src, "SKILL.md"), "app skill content\n");
    mkdirp(join(src, "references", "deep"));
    writeFileSync(join(src, "references", "deep", "guide.md"), "app guide\n");

    // A：target 根本身是软链
    {
      const external = mkdirp(join(base, "external-root"));
      writeFileSync(join(external, "keep.txt"), "untouched");
      const target = join(base, "target-is-symlink");
      symlinkSync(external, target);
      const before = snapshotTree(external);
      assert.throws(() => syncDirectory(src, target), /real directory|symlink/i);
      assert.equal(lstatSync(target).isSymbolicLink(), true, "目标根软链本身不被删也不被跟");
      assert.deepEqual(snapshotTree(external), before, "外部目录不能多出或改动任何文件");
    }

    // B：target 是真目录，但直接父目录 references 是指向外部目录的软链
    {
      const external = mkdirp(join(base, "external-refs"));
      writeFileSync(join(external, "keep.md"), "precious external");
      const target = mkdirp(join(base, "target-refs-symlink"));
      symlinkSync(external, join(target, "references"), "dir");
      const before = snapshotTree(external);
      assert.throws(() => syncDirectory(src, target), /real directory|symlink/i);
      assert.equal(lstatSync(join(target, "references")).isSymbolicLink(), true);
      assert.deepEqual(snapshotTree(external), before, "绝不能顺着 references 目录软链把文件写进外部目录");
    }

    // C：更深层父目录 references/deep 是软链（references 是真目录）
    {
      const external = mkdirp(join(base, "external-deep"));
      writeFileSync(join(external, "guide.md"), "old external guide");
      const target = mkdirp(join(base, "target-deep-symlink"));
      symlinkSync(external, join(mkdirp(join(target, "references")), "deep"), "dir");
      const before = snapshotTree(external);
      assert.throws(() => syncDirectory(src, target), /real directory|symlink/i);
      assert.deepEqual(snapshotTree(external), before);
    }

    // D：通过 installBuiltinSkills 走真实 documents 技能（源里有 references 子目录），references 被换成目录软链时也拒绝且不写外部
    {
      const home = makeFakeHome("builtin-docs-refs-symlink");
      installBuiltinSkills({ home, engineDir, names: ["documents"] });
      const target = join(home, ".zcode", "skills", "documents");
      const refs = join(target, "references");
      rmSync(refs, { recursive: true, force: true });
      const external = mkdirp(join(home, "external-docs-refs"));
      writeFileSync(join(external, "sentinel.txt"), "keep me");
      symlinkSync(external, refs, "dir");
      const before = snapshotTree(external);
      assert.throws(() => installBuiltinSkills({ home, engineDir, names: ["documents"] }), /real directory|symlink/i);
      assert.deepEqual(snapshotTree(external), before, "installBuiltinSkills 同样不能穿过目录软链写外部目录");
      assert.equal(readFileSync(join(target, "SKILL.md"), "utf8").length > 0, true);
    }
  });

  test("非普通文件拒绝：FIFO / socket 位置在 SKILL.md 或目标根时拒绝且不阻塞，普通文件当目标根拒绝，目录当 SKILL.md 拒绝", () => {
    const base = join(root, "non-regular-cases");
    const src = mkdirp(join(base, "src"));
    writeFileSync(join(src, "SKILL.md"), "app skill\n");

    // A：目标根本身是 FIFO / 普通文件 → syncDirectory 抛错
    const fifoRoot = join(base, "fifo-root");
    makeFifo(fifoRoot);
    assert.throws(() => syncDirectory(src, fifoRoot));
    assert.equal(lstatSync(fifoRoot).isFIFO(), true, "FIFO 目标根保持原样");

    const fileRoot = join(base, "plain-file-root");
    writeFileSync(fileRoot, "plain target root");
    assert.throws(() => syncDirectory(src, fileRoot));
    assert.equal(readFileSync(fileRoot, "utf8"), "plain target root");

    // B：App 自有 cli-pandoc 目录里的 SKILL.md 是 FIFO → syncToolSkill 返回 false 而不是卡死读 FIFO 或写坏它
    {
      const fakeEngine = makeMarkedCliEngine("fifo-skillmd-engine");
      const home = makeFakeHome("fifo-skillmd-home");
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);
      const target = join(home, ".zcode", "skills", "cli-pandoc");
      const skillMd = join(target, "SKILL.md");
      unlinkSync(skillMd);
      makeFifo(skillMd);
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), false, "非普通文件必须被拒绝（syncToolSkill 记日志返回 false）");
      assert.equal(lstatSync(skillMd).isFIFO(), true, "FIFO 没被 unlink 也没被写");
    }

    // C：目录占位在 SKILL.md 路径上（非普通文件位置）→ syncDirectory 抛错且不删目录
    {
      const target = mkdirp(join(base, "skillmd-is-dir"));
      mkdirp(join(target, "SKILL.md"));
      writeFileSync(join(target, "SKILL.md", "inner.txt"), "inner");
      assert.throws(() => syncDirectory(src, target));
      assert.equal(readFileSync(join(target, "SKILL.md", "inner.txt"), "utf8"), "inner");
    }

    // D：目标里源中没有的多余 FIFO（prune 只 unlink 目录项本身，绝不 open/read）→ 正常同步且不阻塞
    {
      const target = mkdirp(join(base, "stale-fifo-target"));
      writeFileSync(join(target, "SKILL.md"), "stale");
      const staleFifo = join(target, "stale.pipe");
      makeFifo(staleFifo);
      assert.equal(syncDirectory(src, target), true);
      assert.equal(lstatOrNull(staleFifo), null, "多余 FIFO 的目录项本身被 prune 清掉");
      assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), "app skill\n");
    }

    // E：prune 遇到指向外部目录/外部文件的软链只删链接本身，外部目标与内容完整保留
    {
      const target = mkdirp(join(base, "prune-symlink-target"));
      const externalDir = mkdirp(join(base, "prune-external-dir"));
      mkdirp(join(externalDir, "sub"));
      writeFileSync(join(externalDir, "keep.txt"), "keep-dir");
      writeFileSync(join(externalDir, "sub", "inner.txt"), "keep-inner");
      const externalFile = join(base, "prune-external-file.txt");
      writeFileSync(externalFile, "keep-file");
      const beforeDir = snapshotTree(externalDir);
      symlinkSync(externalDir, join(target, "old-dir-link"), "dir");
      symlinkSync(externalFile, join(target, "old-file-link"));
      symlinkSync(target, join(target, "self-dir-link"), "dir"); // 指回自身的软链也不能让 prune 递归或误删
      assert.equal(syncDirectory(src, target), true);
      assert.equal(lstatOrNull(join(target, "old-dir-link")), null);
      assert.equal(lstatOrNull(join(target, "old-file-link")), null);
      assert.equal(lstatOrNull(join(target, "self-dir-link")), null);
      assert.deepEqual(snapshotTree(externalDir), beforeDir, "prune 绝不能顺着目录软链删外部目录里的文件");
      assert.equal(readFileSync(externalFile, "utf8"), "keep-file");
      assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), "app skill\n");
    }
  });

  test("首次接管后注入同步失败（cli-pandoc）：用户原目录完整搬回原位（含软链与权限节点），配置逐字节恢复，不留备份或半成品", () => {
    const fakeEngine = makeMarkedCliEngine("rollback-cli-engine");
    const sourceDir = join(fakeEngine, "cli", "skills", "cli-pandoc");
    // 在源里塞入深层子目录并把 locked 目录权限设为 000：copy 到 references 时抛 EACCES，保证是同步中途失败。
    const lockedDir = mkdirp(join(sourceDir, "a-locked-dir"));
    writeFileSync(join(lockedDir, "unreadable.md"), "cannot read");
    writeFileSync(join(sourceDir, "zz-after.md"), "after");
    chmodSync(lockedDir, 0o000);

    try {
      const home = makeFakeHome("rollback-cli-home");
      const skillsDir = join(home, ".zcode", "skills");
      const target = join(skillsDir, "cli-pandoc");
      seedRichUserSkill(target, "cli-pandoc");
      const unrelated = join(skillsDir, "my-own-skill");
      mkdirp(unrelated);
      writeFileSync(join(unrelated, "SKILL.md"), "---\nname: my-own-skill\n---\nkeep unrelated\n");

      // 配置同时包含直写路径键与 home 软链别名键：原值各不相同，快照恢复必须原样恢复每一个键。
      const aliasHome = join(home, "..", "home-alias");
      symlinkSync(home, aliasHome);
      const directMd = join(target, "SKILL.md");
      const aliasMd = join(aliasHome, ".zcode", "skills", "cli-pandoc", "SKILL.md");
      const otherMd = join(unrelated, "SKILL.md");
      writeConfig(home, {
        mcp: { servers: { keep: { type: "http", url: "http://127.0.0.1:1234/mcp" } } },
        skillOverrides: {
          [directMd]: { enable: false, custom: "direct-value" },
          [aliasMd]: { enable: true },
          [otherMd]: { enable: false },
        },
        skills: { enabled: true, roots: ["/keep/roots"], [directMd]: { enable: false } },
        skill: { [directMd]: false },
      });

      const userTreeBefore = snapshotTree(target);
      const externalSymlinkTarget = readlinkSync(join(target, "references", "link-to-external.txt"));
      const externalBefore = readFileSync(externalSymlinkTarget, "utf8");
      const configBefore = readConfigText(home);
      const skillsListingBefore = readdirSync(skillsDir).sort();

      const logs = [];
      let ok;
      try {
        ok = syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc", log: (m) => logs.push(m) });
      } finally {
        chmodSync(lockedDir, 0o755);
      }

      assert.equal(ok, false, "注入同步失败后 syncToolSkill 必须返回 false");
      assert.ok(logs.some((line) => line.includes("sync failed")), "失败必须记日志");
      assert.ok(logs.some((line) => line.includes("rollback succeeded")), `应当记录回滚成功：${logs.join(" | ")}`);

      // 1. 用户原技能在原位完整恢复（逐节点对比：无 App 标记、无丢失文件、内部软链仍是同一个软链）
      assert.equal(lstatSync(target).isDirectory(), true);
      assert.equal(lstatSync(target).isSymbolicLink(), false);
      assert.deepEqual(snapshotTree(target), userTreeBefore, "用户原目录必须完整恢复，不能残留 App 文件或丢用户文件");
      assert.equal(readFileSync(externalSymlinkTarget, "utf8"), externalBefore, "用户目录内软链指向的外部文件不能被改动");

      // 2. 不留半拷贝在原位之外的痕迹，也不在扫描根/备份根留下本次备份残留
      assert.deepEqual(readdirSync(skillsDir).sort(), skillsListingBefore, "扫描根目录项与接管前完全一致");
      assert.equal(existsSync(skillBackupsRoot(home)), false, "空的本次备份目录已清理，不在扫描根也不留空壳");

      // 3. 配置路径与所有其它配置逐字节恢复到接管前
      assert.equal(readConfigText(home), configBefore, "config.json 必须逐字节恢复（原 SKILL.md 路径键、别名键、原值全部回来）");

      // 4. 回滚后再次正常同步（源已恢复可读）：App 正常接管成功，用户原内容完整落到扫描根外 skill-backups
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);
      assert.deepEqual(snapshotTree(join(skillBackupsRoot(home), "cli-pandoc-user")), userTreeBefore);
      assert.equal(lstatSync(join(target, OWNER_FILE)).isFile(), true);
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });

  test("首次接管后注入同步失败（内置 yq via installBuiltinSkills）：抛错但原目录完整回滚，已有备份不被覆盖或误删", () => {
    const fakeEngine = makeMarkedBuiltinEngine("rollback-builtin-engine", "yq");
    const sourceDir = join(fakeEngine, "skills", "yq");
    const lockedDir = mkdirp(join(sourceDir, "locked-sub"));
    writeFileSync(join(lockedDir, "x.md"), "secret");
    chmodSync(lockedDir, 0o000);

    try {
      const home = makeFakeHome("rollback-builtin-home");
      const skillsDir = join(home, ".zcode", "skills");
      const target = join(skillsDir, "yq");
      seedRichUserSkill(target, "yq");
      // 备份根已有 -user（普通文件占位也一样测）：回滚不能覆盖、不能删已有备份，也不能留下本次的 -user-2。
      const existingBackup = join(skillBackupsRoot(home), "yq-user");
      mkdirp(existingBackup);
      writeFileSync(join(existingBackup, "SKILL.md"), "更早的备份，不许动");

      const before = snapshotTree(target);
      const skillsBefore = readdirSync(skillsDir).sort();
      const backupsBefore = readdirSync(skillBackupsRoot(home)).sort();

      let threw = false;
      try {
        installBuiltinSkills({ home, engineDir: fakeEngine, names: ["yq"] });
      } catch {
        threw = true;
      } finally {
        chmodSync(lockedDir, 0o755);
      }
      assert.equal(threw, true, "installBuiltinSkills 同步失败按原契约抛错");

      assert.deepEqual(snapshotTree(target), before, "yq 用户原目录完整回到原位");
      assert.equal(existsSync(join(target, OWNER_FILE)), false, "原位不能残留半拷贝进去的 App owner 标记");
      assert.deepEqual(readdirSync(skillsDir).sort(), skillsBefore, "扫描根不残留本次备份或半拷贝目录");
      assert.deepEqual(readdirSync(skillBackupsRoot(home)).sort(), backupsBefore, "备份根不残留本次备份，也不删已有备份");
      assert.equal(readFileSync(join(existingBackup, "SKILL.md"), "utf8"), "更早的备份，不许动");
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });

  test("配置迁移失败与同步失败共用同一套回滚：config 损坏或写入失败时用户目录与已有备份原样不动", () => {
    const fakeEngine = makeMarkedCliEngine("config-rollback-engine");

    // A：config.json 损坏（broken）→ 迁移抛错走统一回滚，坏配置文件一个字节不改
    {
      const home = makeFakeHome("rollback-broken-config");
      const target = join(home, ".zcode", "skills", "cli-pandoc");
      seedRichUserSkill(target, "cli-pandoc");
      const before = snapshotTree(target);
      writeConfig(home, "{ broken json !!!");
      const existing = mkdirp(join(skillBackupsRoot(home), "cli-pandoc-user"));
      writeFileSync(join(existing, "SKILL.md"), "existing backup content");

      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), false);
      assert.deepEqual(snapshotTree(target), before);
      assert.equal(readConfigText(home), "{ broken json !!!");
      assert.deepEqual(readdirSync(skillBackupsRoot(home)), ["cli-pandoc-user"]);
      assert.equal(readFileSync(join(existing, "SKILL.md"), "utf8"), "existing backup content");
      assert.deepEqual(readdirSync(join(home, ".zcode", "skills")), ["cli-pandoc"]);
    }

    // B：config.json 本身有效且可迁移，但 writeZcodeConfig 写 tmp 失败（预建 config.json.tmp 为目录 → EISDIR）
    //    → 统一回滚把用户目录搬回原位，config.json 原文字节不变。
    {
      const home = makeFakeHome("rollback-config-write-fail");
      const target = join(home, ".zcode", "skills", "cli-pandoc");
      seedRichUserSkill(target, "cli-pandoc");
      const before = snapshotTree(target);
      const skillMd = join(target, "SKILL.md");
      const cfgFile = writeConfig(home, { skillOverrides: { [skillMd]: { enable: false } } });
      const cfgBefore = readConfigText(home);
      mkdirSync(`${cfgFile}.tmp`); // 占位成目录，让 writeFileSync(tmp) 必抛 EISDIR

      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), false);
      assert.deepEqual(snapshotTree(target), before);
      assert.equal(readConfigText(home), cfgBefore, "配置迁移写失败时 config.json 原文件不被改动");
      assert.equal(existsSync(skillBackupsRoot(home)), false, "空备份根已清理");
      assert.deepEqual(readdirSync(join(home, ".zcode", "skills")), ["cli-pandoc"]);
    }
  });

  test("备份统一在扫描根外 skill-backups/<skill>-user[-N]：不覆盖已有备份与悬空软链占位、不自动删旧遗留备份、加载器只扫到 App 技能", () => {
    // A：CLI cli-pandoc —— -user 是已有目录、-user-2 是悬空软链 → 新备份到 -user-3；扫描根只有 App 的 cli-pandoc
    {
      const fakeEngine = makeMarkedCliEngine("outside-backup-cli-engine");
      const home = makeFakeHome("outside-backup-cli-home");
      const skillsDir = join(home, ".zcode", "skills");
      const userDir = join(skillsDir, "cli-pandoc");
      seedRichUserSkill(userDir, "cli-pandoc");
      const userTree = snapshotTree(userDir);

      const backupRoot = skillBackupsRoot(home);
      const firstBackup = join(backupRoot, "cli-pandoc-user");
      mkdirp(firstBackup);
      writeFileSync(join(firstBackup, "SKILL.md"), "已有的 -user 备份");
      const danglingName = join(backupRoot, "cli-pandoc-user-2");
      const danglingTarget = join(home, "nowhere-nonexistent");
      symlinkSync(danglingTarget, danglingName);

      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);
      assert.deepEqual(snapshotTree(join(backupRoot, "cli-pandoc-user-3")), userTree);
      assert.equal(readFileSync(join(firstBackup, "SKILL.md"), "utf8"), "已有的 -user 备份");
      assert.equal(lstatSync(danglingName).isSymbolicLink(), true);
      assert.equal(readlinkSync(danglingName), danglingTarget);

      assert.deepEqual(readdirSync(skillsDir), ["cli-pandoc"], "扫描根绝不出现 -user 或 -user-N 新备份");
      const scanned = scanSkillEntries(skillsDir).filter((s) => s.name === "cli-pandoc");
      assert.deepEqual(scanned.map((s) => s.dir), [userDir], "技能加载器在扫描根只看到一个 cli-pandoc（App 的）");
      assert.ok(!existsSync(join(skillsDir, "cli-pandoc-user")));
      assert.ok(!existsSync(join(skillsDir, "cli-pandoc-user-3")));

      // 备份也不会被 removeToolSkill 误删
      assert.equal(removeToolSkill({ home, engineDir: fakeEngine, skill: "cli-pandoc" }), true);
      assert.deepEqual(snapshotTree(join(backupRoot, "cli-pandoc-user-3")), userTree, "卸载 App 副本不动用户备份");
    }

    // B：内置 yq —— 备份根已有 yq-user 不覆盖（用 yq-user-2）；扫描根旧版遗留 yq-user 不自动删除也不改名
    {
      const home = makeFakeHome("outside-backup-builtin-home");
      const skillsDir = join(home, ".zcode", "skills");
      const userDir = join(skillsDir, "yq");
      seedRichUserSkill(userDir, "yq");
      const userTree = snapshotTree(userDir);

      const backupRoot = skillBackupsRoot(home);
      const existing = join(backupRoot, "yq-user");
      mkdirp(existing);
      writeFileSync(join(existing, "SKILL.md"), "skill-backups 里已有的 yq-user");
      const legacy = join(skillsDir, "yq-user");
      mkdirp(legacy);
      writeFileSync(join(legacy, "SKILL.md"), "旧版留在扫描根的遗留备份");

      const result = installBuiltinSkills({ home, engineDir, names: ["yq"] });
      assert.equal(result.length, 1);
      assert.deepEqual(snapshotTree(join(backupRoot, "yq-user-2")), userTree);
      assert.equal(readFileSync(join(existing, "SKILL.md"), "utf8"), "skill-backups 里已有的 yq-user", "不覆盖 skill-backups 已有备份");
      assert.equal(readFileSync(join(legacy, "SKILL.md"), "utf8"), "旧版留在扫描根的遗留备份", "不自动删旧版遗留备份");
      assert.ok(!existsSync(join(skillsDir, "yq-user-2")), "新备份绝不出现在扫描根");
      assert.deepEqual(readdirSync(skillsDir).sort(), ["yq", "yq-user"]);
      assert.equal(readFileSync(join(userDir, "SKILL.md"), "utf8"), readFileSync(join(engineDir, "skills", "yq", "SKILL.md"), "utf8"));
    }

    // C：备份根本身是目录软链指向外部目录 → 拒绝把用户目录搬进外部目录，用户原目录原地不动
    {
      const fakeEngine = makeMarkedCliEngine("symlink-backup-root-engine");
      const home = makeFakeHome("symlink-backup-root-home");
      const target = join(home, ".zcode", "skills", "cli-pandoc");
      seedRichUserSkill(target, "cli-pandoc");
      const before = snapshotTree(target);
      const external = mkdirp(join(home, "external-backup-root"));
      symlinkSync(external, skillBackupsRoot(home), "dir");

      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), false);
      assert.deepEqual(snapshotTree(target), before, "备份根是软链时拒绝接管，用户原目录完整留在原位");
      assert.deepEqual(readdirSync(external), [], "不能顺着备份根软链往外部目录搬用户文件");
      assert.deepEqual(readdirSync(join(home, ".zcode", "skills")), ["cli-pandoc"]);
    }
  });
} finally {
  restorePermissiveDirs(root);
  rmSync(root, { recursive: true, force: true });
}

console.log(`ok：${passed} 组检查全部通过`);
