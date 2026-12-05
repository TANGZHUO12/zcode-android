// 这台设备上有哪些命令行工具、怎么用：引擎启动时写一份技能到 ~/.zcode/skills/android-cli/SKILL.md，
// 让智能体每次遇到「跑命令」都知道该用什么、不该用什么。内容随版本更新（文件里有版本号，变了就重写）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = 6;

const SKILL = `---
name: android-cli
description: 在这台安卓手机的 App 里跑命令行时用。说明本机有哪些工具（node、rg、bash、系统自带的 toybox 命令）、哪些没有（python3、git、curl、zip、wget），以及几条限制（能读写哪些地方、什么程序不能运行）。要在手机上编安卓 App 用 zc（见 android-build 技能）。
---

# 本机的命令行环境

这是一个安卓手机上的 App，服务端和智能体跑在 App 自己的进程里。PATH 里能用的有三部分：

1. App 自带的：\`node\`（24.x）、\`rg\`（ripgrep）、\`bash\`（5.2）
2. 安卓系统自带的 \`/system/bin\`：toybox 提供约两百个常用命令（\`ls\`、\`cat\`、\`cp\`、\`mv\`、\`rm\`、\`mkdir\`、\`head\`、\`tail\`、\`wc\`、\`grep\`、\`sed\`、\`find\`、\`sort\`、\`uniq\`、\`cut\`、\`tr\`、\`date\`、\`df\`、\`du\`、\`stat\`、\`xargs\`、\`tar\`、\`gzip\`、\`diff\`、\`base64\`、\`md5sum\`、\`strings\`、\`od\`、\`timeout\`、\`env\`、\`uname\`、\`which\`、\`realpath\`、\`printf\`、\`seq\`、\`file\`、\`vi\`…），外加独立的 \`awk\`、\`unzip\`、\`sh\`，以及 \`pm\`、\`settings\`、\`getprop\`、\`logcat\` 这些安卓命令
3. \`/system/xbin\`（通常为空）

\`command -v ls\` 可能显示 \`/bin/ls\` 或 \`/sbin/ls\`：在安卓上这些目录都指向 \`/system/bin\`，是同一个程序，正常。

**没有**：\`python3\`、\`git\`、\`curl\`、\`zip\`（只能解压，不能打包）、\`wget\`、\`patch\`、\`xz\`、任何 JDK / Android SDK / adb。

## 规则

- 命令直接写名字就行（\`ls\`、\`cat\`、\`head\`…），不需要 \`/system/bin/\` 前缀。\`[[ -x 文件 ]]\`、\`[ -r 文件 ]\`、\`type\`、\`command -v\`、\`which\` 都能用。
- **要在手机上编安卓 App**：用 \`zc init\` / \`zc build\` / \`zc install\`（还有 \`aapt2\`、\`javac\`、\`d8\`、\`apksigner\`），做法和限制见 android-build 技能。只能编纯 Java 8 的 App。
- 读写文件只能在 App 自己的目录（所有工作区都在里面，\`~\` 也算）和 \`Download\` 里；\`files/bin\`、\`files/engine\` 这些是只读的受保护目录，命令里提到它们会被直接拒绝（退出码 126）。
- 临时文件放 \`$TMPDIR\`（已经指到 App 自己的临时目录）。安卓上没有 \`/tmp\`、\`/var/tmp\`，别往那里写。
- **能运行的程序只有系统自带的和 App 自带的 node、rg、bash。** 放进 App 数据目录的可执行文件（下载的二进制、自己编译出来的）系统一律不让运行（\`Permission denied\`，退出码 126）。脚本不受影响：\`node 脚本.mjs\`、\`bash 脚本.sh\` 都能跑。
- 不要用 \`busybox\`：这个 App 以前带过 BusyBox，在本机上它的命令一执行就会被系统杀掉，还会连带把整条命令的输出丢掉。现在没有 busybox。
- 搜索文件内容优先用 \`rg\`（快、支持正则），不要用 \`grep -r\`。
- 需要脚本时用 \`node\`（\`node -e '…'\` 或写成 .mjs 再跑），没有 python。
- 下载用 \`node -e "fetch(url).then(r=>r.text()).then(t=>require('fs').writeFileSync('x',t))"\`，没有 curl / wget。
- 打包压缩用 \`tar\` + \`gzip\`（\`tar -czf\`、\`tar -xzf\`）；要 .zip 只能找 node 的库，系统没有 zip 命令。
- 读 \`/proc/version\` 这类内核文件会被系统拒绝（Permission denied），这是正常的，不是命令坏了。
- toybox 的命令参数比 GNU 的少：\`--version\`、\`-P\` 这类常见参数可能不支持。命令失败先看退出码和 stderr。

## 已验证可用（2026-12-05，P26 真机的 App 进程里，直接写命令名）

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
