// 这台设备上有哪些命令行工具、怎么用：引擎启动时写一份技能到 ~/.zcode/skills/android-cli/SKILL.md，
// 让智能体每次遇到「跑命令」都知道该用什么、不该用什么。内容随版本更新（文件里有版本号，变了就重写）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = 3;

const SKILL = `---
name: android-cli
description: 在这台安卓手机的 App 里跑命令行时用。说明本机有哪些工具（node、rg、bash、系统自带的 toybox 命令）、哪些没有（python3、git、curl、zip、wget），以及踩过的坑（不要用 busybox）。
---

# 本机的命令行环境

这是一个安卓手机上的 App，服务端和智能体跑在 App 自己的进程里。PATH 里只有三部分：

1. App 自带的：\`node\`（24.x）、\`rg\`（ripgrep）、\`bash\`（5.2）
2. 安卓系统自带的 \`/system/bin\`：toybox 提供约两百个常用命令（\`ls\`、\`cat\`、\`cp\`、\`mv\`、\`rm\`、\`mkdir\`、\`head\`、\`tail\`、\`wc\`、\`grep\`、\`sed\`、\`find\`、\`sort\`、\`uniq\`、\`cut\`、\`tr\`、\`date\`、\`df\`、\`du\`、\`stat\`、\`xargs\`、\`tar\`、\`gzip\`、\`diff\`、\`base64\`、\`md5sum\`、\`strings\`、\`od\`、\`timeout\`、\`env\`、\`uname\`、\`which\`、\`realpath\`、\`printf\`、\`seq\`、\`file\`、\`vi\`…），外加独立的 \`awk\`、\`unzip\`、\`sh\`
3. \`/system/xbin\`（通常为空）

**没有**：\`python3\`、\`git\`、\`curl\`、\`zip\`（只能解压，不能打包）、\`wget\`、\`patch\`、\`xz\`、任何 JDK / Android SDK / adb。

## 规则

- 直接用命令名就行（\`ls\`、\`cat\`、\`head\`…），PATH 和命令路径都已经预设好，不需要写 \`/system/bin/\` 前缀。
- 读写文件只能在工作区和 `Download` 里；`files/bin`、`files/engine` 这些是只读的受保护目录，命令里提到它们会被直接拒绝（退出码 126）。
- **不要用 \`type -a\` / \`type -p\` 这类「列出命令所有位置」的写法**：它们会强制全盘查找，在这台手机上会被系统杀掉（退出码 159）。
  想知道命令在哪，用 \`command -v\`。
- **不要用裸名 \`bash\`**（会触发上面同一类问题）：需要嵌套 shell 时用 \`$BASH\`，或者直接不需要嵌套。
- **不要用 \`busybox\`**：这个 App 以前带过 BusyBox，在本机上它的命令一执行就会被系统杀掉（Bad system call），
  还会连带把整条命令的输出丢掉。现在没有 busybox 命令了，也不要用 \`/system/bin/toybox <命令>\` 这种写法绕。
- 搜索文件内容优先用 \`rg\`（快、支持正则），不要用 \`grep -r\`。
- 需要脚本时用 \`node\`（\`node -e '…'\` 或写成 .mjs 再跑），没有 python。
- 下载用 \`node -e "fetch(url).then(r=>r.text()).then(t=>require('fs').writeFileSync('x',t))"\`，没有 curl / wget。
- 打包压缩用 \`tar\` + \`gzip\`（\`tar -czf\`、\`tar -xzf\`）；要 .zip 只能找 node 的库，系统没有 zip 命令。
- 读 \`/proc/version\` 这类内核文件会被系统拒绝（Permission denied），这是正常的，不是命令坏了。
- 命令失败时先看**退出码和 stderr**：toybox 的命令参数比 GNU 少，\`--version\`、\`-P\` 这类常见参数可能不支持。
- 一次跑多条命令时用 \`;\` 或 \`&&\` 串起来，但一条失败会带走后面的输出——排查问题时一条一条跑。

## 已验证可用（2026-12-05，P26 真机的 App 进程里实测）

cat、head、tail、wc、grep、sed、find、cp、mv、rm、mkdir、touch、chmod、sort、uniq、cut、tr、date、df、du、stat、
xargs、tar、gzip、diff、strings、od、env、uname、sh、awk、unzip、node、rg、bash 全部能执行；
python3、git、curl、zip、wget、java、javac、gradle、aapt2、adb 都没有。
`;

/** 写/更新这份技能（内容有版本号，版本没变就不动，免得每次启动都改文件）。 */
export function writeDeviceToolsSkill(home) {
  try {
    const dir = join(home, ".zcode", "skills", "android-cli");
    const file = join(dir, "SKILL.md");
    if (existsSync(file)) {
      const current = readFileSync(file, "utf8");
      if (current.includes(`android-cli version:${VERSION}`)) return;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, SKILL + `\n<!-- android-cli version:${VERSION} -->\n`);
  } catch {
    // 写不进去不影响引擎启动（比如只读的旧数据）。
  }
}
