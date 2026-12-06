// 内置技能：engine/skills/<名字>/SKILL.md，一个目录一份，随引擎包走。引擎启动时全部装到用户的技能目录
// ~/.zcode/skills/<名字>/SKILL.md，装完就是开启的——ZCode 里技能的总开关默认是开的，单个技能只要没被用户手动关掉就生效，
// 所以这里不用再管「启用」。
//
// 装着的和项目里的文件不一样就重写。这些技能由 App 自己维护：用户改了，下次启动会被还原；要改给模型看的说明，
// 改 engine/skills/ 下对应的文件（改完跑 node tools/test-builtin-skills.cjs）。
//
// 现在有八份（名单以 tools/test-builtin-skills.cjs 为准）：
//   android-build        怎么在手机上编安卓 App（zc init / zc build / zc install）
//   android-cli          这台手机的命令行环境有什么、没什么，几条硬限制
//   documents            怎么读 docx / xlsx / pptx / pdf 这些文档
//   git                  九个 git_ 工具
//   npm-packages         用 pnpm 装包，前端工具链怎么用
//   python-run           用 python_run 跑 Python
//   zcode-browser        怎么用内置浏览器
//   涂鸦zcode使用引导     在这个 App 里工作的基本规矩和踩过的坑（入口性质，另外几份管各自的那一块）
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
 */
export function installBuiltinSkills({ home, engineDir, names, log = () => {} }) {
  const result = [];
  for (const skill of builtinSkills(engineDir)) {
    if (names && !names.includes(skill.name)) continue;
    const file = join(home, ".zcode", "skills", skill.name, "SKILL.md");
    const changed = !existsSync(file) || readFileSync(file, "utf8") !== skill.content;
    if (changed) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, skill.content);
    }
    log(`builtin skill ${skill.name}: ${changed ? "installed" : "up to date"}`);
    result.push({ name: skill.name, file, changed });
  }
  return result;
}
