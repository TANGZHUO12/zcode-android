// 内置技能：engine/skills/<名字>/SKILL.md，一个目录一份，随引擎包走。引擎启动时全部装到用户的技能目录
// ~/.zcode/skills/<名字>/SKILL.md，装完就是开启的——ZCode 里技能的总开关默认是开的，单个技能只要没被用户手动关掉就生效，
// 所以这里不用再管「启用」。
//
// 装着的和项目里的文件不一样就重写。这些技能由 App 自己维护：用户改了，下次启动会被还原；要改给模型看的说明，
// 改 engine/skills/ 下对应的文件（改完跑 node tools/test-builtin-skills.cjs）。
//
// 现在有十五份（名单以 tools/test-builtin-skills.cjs 为准）：
//   java-projects        Java / Kotlin / Gradle，以及在手机上编安卓 App（1.6.0 起；JDK 等是项目级依赖）
//   c-go-projects        怎么写 C 程序（cc / tcc / make）、怎么用 Go 工具链（go build / gofmt / go-run / go-test）
//   documents            怎么读文档，怎么用随 App 带的 docx / pptxgenjs 写文档并自检
//   dynamic-workflows    上游 ZCode 自带的、原样复制的：教模型写工作流脚本（1.6.0 加；很长，模型用到时才读；见它目录里的 NOTICE.md）
//   git                  真 git 命令怎么用（1.6.2 起；那套 git_ 工具已经退役）
//   nas                  什么时候该借 NAS、什么时候手机自己就能干
//   npm-packages         用 pnpm 装包，前端工具链怎么用（写文档的两个库已经随 App 带，不用装）
//   protobuf             用内置的 protoc 36.2 编译 .proto（C++ / C# / Java / Kotlin / Python / PHP / Ruby 等和描述符集合，带标准库和三个 upb 插件）
//   vault                密码箱：模型只能存 / 列 / 删，读不到密码，每次操作要用户在 App 里输密码（1.7.4）
//   python-run           用 python_run 跑 Python（含 numpy / pandas / matplotlib 和 py-* 项目级包组）
//   yq                   用内置 yq（官方 v4.55.1，Android/arm64）查询 / 转换 / 受控修改 YAML / JSON / XML / TOML / CSV / Properties（1.7.6；不是外置 CLI，不在 zc-tool builtin）
//   zcode-browser        怎么用内置浏览器（十七个工具，含调试三件套、执行页面 JS、看文档的任意一页）
//   cli                  外置命令行工具的通用规矩（装、删、开关都在「设置 → CLI」，模型只有 cli_list / cli_run）
//   media                内置的图片 / 视频 / 音频 / 字幕工具怎么用（17 个：15 个处理工具 + media_status / media_cancel，全部在手机本地做）
//   涂鸦zcode使用引导     在这个 App 里工作的基本规矩：文件范围、PATH 上有什么、命令底线、踩过的坑（入口性质，另外几份管各自的那一块）
//
// 无线调试（1.6.5）没有单独的一份：用法和规矩写在六个 adbw_ 工具自己的说明里（模型每次都看得到），
// 配对在「设置 → 权限 → 对外调试」里做。
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

// 以前是内置技能、后来并进别的技能或者改了名的。它们当年被装进了用户的技能目录，升级之后还留在那儿，
// 用户会在「设置 → 技能」里看到一份没人维护的旧拷贝（2026-12-09 小米真机：android-cli 并进了使用引导、
// c-projects 改名成 c-go-projects，两个旧的都还在列表里；1.6.0：android-build 并进了 java-projects）。
// 所以每次启动把它们从用户的技能目录里删掉。这些目录一直是「引擎装的、引擎管的」（用户改了会被还原，见下），
// 删它们不算动用户自己的东西。以后再退役一份，往这里加名字。
// 「无线调试」是 1.6.5 开发期间装到过测试设备上的（没发布过）：后来改成工具固定存在、说明并进工具自己，那一份退役。
export const RETIRED_SKILLS = ["android-cli", "c-projects", "android-build", "无线调试"];

// 新增内置技能第一次接管一个名字时，源目录带这个文件来声明所有权。旧版用户若已经自己建过同名目录，
// 先原样改名保留，再安装内置版本；之后目标里有同一个标记，就可以按普通内置技能更新。
const BUILTIN_OWNER_FILE = ".zcode-builtin-owner";
// 用户同名技能的备份统一放在技能扫描根（~/.zcode/skills）之外，避免备份里的同名 SKILL.md 被技能加载器扫出来。
// 旧版遗留在 ~/.zcode/skills/<name>-user 的备份不自动删除、不覆盖；新备份只在 skill-backups 里避让已有名字。
const SKILL_BACKUP_ROOT_NAME = "skill-backups";

/** 项目里有哪些内置技能：[{ name, file, content }]，按名字排序（名字就是目录名）。 */
export function builtinSkills(engineDir = import.meta.dirname) {
  const root = join(engineDir, "skills");
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(root, entry.name, "SKILL.md")))
    .map(entry => {
      const file = join(root, entry.name, "SKILL.md");
      return { name: entry.name, file, content: readFileSync(file, "utf8") };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/**
 * 把内置技能装到用户的技能目录。[names] 给了就只装这几个。
 * 返回 [{ name, file, changed }]。装不上会抛错，由调用方决定是记日志还是别的——不该因为装不上技能影响引擎启动。
 *
 * **整棵目录一起同步**，不是只写 SKILL.md：`documents` 这类技能除了 SKILL.md 还有 `references/`、`scenes/`
 * 和 `NOTICE.md`，SKILL.md 里让模型去读「本技能目录下的 references/xxx.md」。1.5.9 之前这里只写 SKILL.md，
 * 那些文件从来没被装进去过，模型读不到（真机上发现的）。同步规则：内容不同的覆盖、源里删掉的也删掉、
 * 用户改过的会被还原（和原来「改坏了会还原」是同一套语义）。
 */
export function installBuiltinSkills({ home, engineDir, names, log = () => {} }) {
  // engineDir 没给就是这个模块自己所在的目录：有的调用方只给 home（浏览器桥、Python 桥、构建工具各自补装自己那一份技能）。
  const root = engineDir || import.meta.dirname;
  const result = [];
  for (const skill of builtinSkills(root)) {
    if (names && !names.includes(skill.name)) continue;
    const source = join(root, "skills", skill.name);
    const target = join(home, ".zcode", "skills", skill.name);
    const takeover = preserveUserSkillBeforeFirstInstall(source, target, log, { home });
    let changed;
    try {
      changed = syncDirectory(source, target);
    } catch (error) {
      // 首次接管才把用户原目录搬到了备份：同步失败必须把半成品清掉、把原目录完整搬回原位（配置未动，路径自然指回原技能）。
      if (takeover) rollbackPreservedUserSkill(takeover, log);
      throw error;
    }
    log(`builtin skill ${skill.name}: ${changed ? "installed" : "up to date"}`);
    result.push({ name: skill.name, file: join(target, "SKILL.md"), changed });
  }
  // 整体安装（启动时那一次）顺带把退役的清掉；只补装某一份的调用方不碰别的。
  if (!names) removeRetiredSkills({ home, log });
  return result;
}

/**
 * 新增内置技能首次占用一个名字时，保留旧版用户已经建立的同名内容。
 * 备份放在扫描根外的 `<home>/.zcode/skill-backups/<name>-user[-N]`（用 lstat 避让普通文件、目录和悬空软链占位，不覆盖任何已有备份）；
 * 旧版留在 `~/.zcode/skills/<name>-user` 的备份原样不动。发生接管时返回回滚凭据，未接管返回 null。
 */
function preserveUserSkillBeforeFirstInstall(source, target, log, { home } = {}) {
  const sourceMarker = join(source, BUILTIN_OWNER_FILE);
  try {
    if (!lstatSync(sourceMarker).isFile()) return null;
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
  const targetStat = lstatOrNull(target);
  if (!targetStat) return null;
  // 符号链接本身也原样保留（targetStat.isDirectory() 对 lstat 的软链是 false），不能跟随它去读或写目标。
  if (targetStat.isDirectory() && hasCurrentBuiltinOwner(source, target)) return null;

  const name = basename(target);
  const homeRoot = home ? resolve(home) : dirname(dirname(dirname(resolve(target))));
  const backupRoot = join(homeRoot, ".zcode", SKILL_BACKUP_ROOT_NAME);
  const backupRootStat = lstatOrNull(backupRoot);
  if (backupRootStat) assertRealDirectory(backupRoot, backupRootStat);
  else mkdirSync(backupRoot, { recursive: true });

  let backupName = `${name}-user`;
  for (let index = 2; pathExists(join(backupRoot, backupName)); index++) backupName = `${name}-user-${index}`;
  const backup = join(backupRoot, backupName);
  const takeover = { target, backupPath: backup, backupRoot };
  try {
    renameSync(target, backup);
    if (!pathExists(backup) || pathExists(target)) {
      throw new Error(`could not preserve existing skill ${name}`);
    }
  } catch (error) {
    rollbackPreservedUserSkill(takeover, log);
    throw error;
  }
  log(`existing user skill ${name}: preserved outside skills root as ${SKILL_BACKUP_ROOT_NAME}/${backupName}`);
  return takeover;
}

/** 首次接管后的回滚：清掉原位上的同步半成品（若是软链只删链接本身），把用户原目录从备份原样 rename 回原位。 */
function rollbackPreservedUserSkill({ target, backupPath, backupRoot }, log) {
  const name = basename(target);
  try {
    const stat = lstatOrNull(target);
    if (stat) {
      if (stat.isDirectory()) rmSync(target, { recursive: true, force: true });
      else unlinkSync(target);
    }
    if (pathExists(backupPath)) renameSync(backupPath, target);
  } catch (error) {
    log(`existing user skill ${name}: rollback to original location failed: ${error && error.message ? error.message : error}`);
  }
  // 只删空目录：若备份根里已有别的备份则 ENOTEMPTY 跳过，绝不动已有备份。
  try { rmdirSync(backupRoot); } catch { /* 非空或已不存在都忽略 */ }
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

function assertRealDirectory(path, stat) {
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`target path is not a real directory (symlink and non-directory refused): ${path}`);
  }
}

/** 确保目标树内从 targetRoot 到 dir 的每一级都是真实目录（lstat 核实，软链与非目录一律拒绝），绝不穿过目录软链。 */
function ensureTargetSubdir(targetRoot, dir) {
  assertRealDirectory(targetRoot, lstatOrNull(targetRoot));
  const rel = relative(targetRoot, dir);
  if (!rel) return;
  let current = targetRoot;
  for (const segment of rel.split(sep)) {
    current = join(current, segment);
    const existing = lstatOrNull(current);
    if (existing) {
      assertRealDirectory(current, existing);
    } else {
      mkdirSync(current);
      assertRealDirectory(current, lstatSync(current));
    }
  }
}

function hasCurrentBuiltinOwner(source, target) {
  const targetMarker = join(target, BUILTIN_OWNER_FILE);
  try {
    // 只看普通文件，而且内容必须和本次源里的标记一致；用户目录里恰好有个同名文件不算授权覆盖。
    if (!lstatSync(targetMarker).isFile()) return false;
    return readFileSync(targetMarker).equals(readFileSync(join(source, BUILTIN_OWNER_FILE)));
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

function pathExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** 把退役的内置技能从用户的技能目录里删掉（见 RETIRED_SKILLS）。返回删掉的名字。 */
export function removeRetiredSkills({ home, log = () => {} }) {
  const removed = [];
  for (const name of RETIRED_SKILLS) {
    const dir = join(home, ".zcode", "skills", name);
    try {
      // 是链接就只删链接本身，不动它指向的地方；不是目录的东西也不碰。
      if (!safeRemoveDirectory(dir, { removeSymlink: true })) continue;
      removed.push(name);
      log(`retired builtin skill ${name}: removed`);
    } catch (error) {
      log(`retired builtin skill ${name}: could not remove: ${error && error.message ? error.message : error}`);
    }
  }
  return removed;
}

/**
 * 安全删除一个目录。
 * - 不存在：返回 false。
 * - 默认（removeSymlink = false）：只删真正的目录本身；普通文件、符号链接一律不动并返回 false。
 * - removeSymlink = true：符号链接只删链接本身（不动它指向的地方），非目录仍不动。
 */
export function safeRemoveDirectory(dir, { removeSymlink = false } = {}) {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    if (!removeSymlink) return false;
    unlinkSync(dir);
    return true;
  }
  if (!stat.isDirectory()) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * 把一个目录树同步到另一处（内容不同就覆盖，源里没有的删掉）。返回有没有改动。
 * 目标侧安全规则（目标目录是模型可写的，不能信任里面的节点类型）：
 * - 每个目标路径先 lstat（绝不 exists/stat 跟随软链）：
 *   - 目标文件位置是软链：只 unlink 链接本身（含悬空软链），绝不读写它指向的目标，再写成新的普通文件；
 *   - 目标文件位置是非普通文件（FIFO、socket、设备、目录等）：拒绝并抛错，绝不 read/write 它；
 *   - 目标根目录与文件路径的每一级父目录都必须是真实目录（lstat isDirectory 且非软链），遇到目录软链直接拒绝，绝不穿过软链逃逸。
 * - prune 也只处理 lstat 到的节点本身：软链只 unlink 链接本身，目录只在确认真实目录后递归并用 rmdir 删空目录。
 */
export function syncDirectory(source, target) {
  const sourceRoot = resolve(source);
  const targetRoot = resolve(target);
  const targetRootStat = lstatOrNull(targetRoot);
  if (targetRootStat) assertRealDirectory(targetRoot, targetRootStat);
  else {
    mkdirSync(targetRoot, { recursive: true });
    assertRealDirectory(targetRoot, lstatSync(targetRoot));
  }

  let changed = false;
  const wanted = new Set();
  const writeNewFile = (dst, content) => {
    // 独占创建（wx）：即便检查与写入之间被塞进软链，也宁可报错绝不顺着软链写。
    writeFileSync(dst, content, { flag: "wx" });
  };
  const copy = (from, to) => {
    for (const entry of readdirSync(from)) {
      const src = join(from, entry);
      const dst = join(to, entry);
      const srcStat = lstatSync(src);
      if (srcStat.isDirectory()) {
        ensureTargetSubdir(targetRoot, dst);
        copy(src, dst);
        continue;
      }
      if (!srcStat.isFile()) {
        throw new Error(`unsupported non-regular source entry: ${src}`);
      }
      wanted.add(dst);
      const dstStat = lstatOrNull(dst);
      if (dstStat) {
        if (dstStat.isSymbolicLink()) {
          // 软链只删链接本身，绝不 readFileSync / existsSync 跟随它。
          unlinkSync(dst);
          writeNewFile(dst, readFileSync(src));
          changed = true;
          continue;
        }
        if (!dstStat.isFile()) {
          throw new Error(`refusing to overwrite non-regular file in target: ${dst}`);
        }
        const content = readFileSync(src);
        const previous = readFileSync(dst);
        if (previous.equals(content)) continue;
        // 先 unlink 再新建：不通过共享 inode（如硬链）改动别处文件，wx 保证不会写到软链上。
        unlinkSync(dst);
        writeNewFile(dst, content);
        changed = true;
        continue;
      }
      // 目标原本不存在：父目录 to 已在 ensureTargetSubdir / 上层调用里逐层核实为真实目录。
      ensureTargetSubdir(targetRoot, to);
      writeNewFile(dst, readFileSync(src));
      changed = true;
    }
  };
  copy(sourceRoot, targetRoot);

  // 源里已经没有的东西（作者删掉了一份参考、或者改了目录结构）在用户那边也删掉。
  // 这个目录整个是引擎装的，所以可以按「以源为准」来。
  const prune = (dir) => {
    assertRealDirectory(dir, lstatOrNull(dir));
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      const stat = lstatOrNull(path);
      if (!stat) continue;
      if (stat.isSymbolicLink()) {
        if (!wanted.has(path)) {
          unlinkSync(path); // 只删链接本身，绝不跟随
          changed = true;
        }
        continue;
      }
      if (stat.isDirectory()) {
        prune(path);
        if (readdirSync(path).length === 0) {
          rmdirSync(path);
          changed = true;
        }
      } else if (!wanted.has(path)) {
        unlinkSync(path);
        changed = true;
      }
    }
  };
  prune(targetRoot);
  return changed;
}
