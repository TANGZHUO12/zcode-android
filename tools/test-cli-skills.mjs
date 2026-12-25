#!/usr/bin/env node
// 验证 1.6.7 CLI 随行技能（engine/cli/skills/** 与 engine/cli/skills.mjs）。
//
//   source tools/env.sh && node tools/test-cli-skills.mjs
//
// 所有文件系统测试都在临时目录里跑（假的 appDir / engineDir / home），绝不碰真实的 ~/.zcode。
import assert from "node:assert/strict";
import {
  existsSync,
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
const cliSkillsRoot = join(engineDir, "cli", "skills");

const { syncToolSkill, removeToolSkill, syncCliToolSkills } = await import(
  join(engineDir, "cli", "skills.mjs")
);
const { settingsRemove, settingsSetEnabled, toolDefinitions, modeRule } = await import(join(engineDir, "cli", "server.mjs"));
const { CATALOG } = await import(join(engineDir, "cli", "state.mjs"));
const { safeRemoveDirectory, syncDirectory } = await import(
  join(engineDir, "builtin-skills.mjs")
);

const EXPECTED_SKILLS = ["cli-curl", "cli-dart", "cli-dotnet", "cli-ffmpeg", "cli-imagemagick", "cli-jdk", "cli-latex", "cli-libtv", "cli-ocr", "cli-octave", "cli-pandoc", "cli-php", "cli-python", "cli-r", "cli-rust", "cli-sqlline", "cli-ssh"];
const root = realpathSync(mkdtempSync(join(tmpdir(), "zcode-cli-skills-")));
let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

function walkFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, rel));
    else out.push(rel);
  }
  return out.sort();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeFakeEngine(name, skills = ["cli-libtv", "cli-python", "cli-ffmpeg"]) {
  const fakeEngine = join(root, name, "engine");
  for (const skill of skills) {
    const src = join(cliSkillsRoot, skill);
    const dst = join(fakeEngine, "cli", "skills", skill);
    syncDirectory(src, dst);
  }
  return fakeEngine;
}

function makeFakeAppAndHome(name) {
  const base = join(root, name);
  const appDir = join(base, "app");
  const home = join(base, "home");
  mkdirSync(join(appDir, "files", "cli"), { recursive: true });
  mkdirSync(home, { recursive: true });
  return { appDir, home };
}

function installFakeTool(appDir, { name, executable, record, withExecutable = true }) {
  const dir = join(appDir, "files", "cli", name);
  if (withExecutable) {
    const exe = join(dir, executable);
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, "#!/bin/sh\n");
  }
  const regFile = join(appDir, "files", "cli", "registry.json");
  let reg = {};
  if (existsSync(regFile)) reg = JSON.parse(readFileSync(regFile, "utf8"));
  reg[name] = record;
  writeFileSync(regFile, JSON.stringify(reg, null, 2) + "\n");
}

function writeConfig(home, config) {
  const file = join(home, ".zcode", "cli", "config.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof config === "string" ? config : JSON.stringify(config, null, 2));
  return file;
}

function readConfig(home) {
  return JSON.parse(readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8"));
}

const PANDOC_OWNER_CONTENT = "managed-by: 涂鸦zcode\nskill: cli-pandoc\nsince: 1.7.7\n";

function pandocSourceDir(engine) {
  return join(engine, "cli", "skills", "cli-pandoc");
}

function installFakePandoc(appDir, { enabled = true, withExecutable = true } = {}) {
  installFakeTool(appDir, {
    name: "pandoc",
    executable: "bin/pandoc",
    withExecutable,
    record: {
      name: "pandoc",
      version: "3.1.11.1+ds-2",
      kind: "glibc",
      installedAt: "2026-12-22T00:00:00.000Z",
      executable: "bin/pandoc",
      enabled,
      skill: "cli-pandoc",
    },
  });
}

const PANDOC_USER_SKILL_MD = "---\nname: cli-pandoc\n---\n用户自己的 pandoc 技能\n";

function skillBackupsRoot(home) {
  return join(home, ".zcode", "skill-backups");
}

function seedUserPandocDir(home) {
  const dir = join(home, ".zcode", "skills", "cli-pandoc");
  mkdirSync(join(dir, "references", "nested"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), PANDOC_USER_SKILL_MD);
  writeFileSync(join(dir, "references", "nested", "keep.md"), "不能丢的用户参考资料\n");
  writeFileSync(join(dir, "references", "nested", "template.latex"), "用户模板 $body$\n");
  return dir;
}

function assertUserPandocFiles(dir) {
  assert.equal(readFileSync(join(dir, "SKILL.md"), "utf8"), PANDOC_USER_SKILL_MD);
  assert.equal(readFileSync(join(dir, "references", "nested", "keep.md"), "utf8"), "不能丢的用户参考资料\n");
  assert.equal(readFileSync(join(dir, "references", "nested", "template.latex"), "utf8"), "用户模板 $body$\n");
}

/** 模拟技能加载器扫描 ~/.zcode/skills 的直接子目录：返回 [{ dir, name }]。备份在扫描根外时不该出现。 */
function scanSkillEntries(skillsDir) {
  if (!existsSync(skillsDir)) return [];
  const found = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    const full = join(skillsDir, entry.name);
    if (!existsSync(join(full, "SKILL.md"))) continue;
    const text = readFileSync(join(full, "SKILL.md"), "utf8");
    const m = text.match(/^name:\s*([^\r\n]+)/m);
    found.push({ dir: full, name: m ? m[1].trim() : entry.name });
  }
  return found;
}

function assertAppPandocDir(engine, home) {
  const target = join(home, ".zcode", "skills", "cli-pandoc");
  const targetStat = lstatSync(target);
  assert.equal(targetStat.isSymbolicLink(), false, "App 副本位置必须是真目录而不是软链");
  assert.equal(targetStat.isDirectory(), true);
  assert.equal(
    readFileSync(join(target, "SKILL.md"), "utf8"),
    readFileSync(join(pandocSourceDir(engine), "SKILL.md"), "utf8"),
  );
  const markerStat = lstatSync(join(target, ".zcode-builtin-owner"));
  assert.equal(markerStat.isFile(), true, "App 副本的 owner 标记必须是普通文件");
  assert.equal(readFileSync(join(target, ".zcode-builtin-owner"), "utf8"), PANDOC_OWNER_CONTENT);
}

function seedPandocOverrides(home, backupDirName = "cli-pandoc-user") {
  const skillsDir = join(home, ".zcode", "skills");
  const appSkillMd = join(skillsDir, "cli-pandoc", "SKILL.md");
  const userBackupSkillMd = join(skillBackupsRoot(home), backupDirName, "SKILL.md");
  const otherSkillMd = join(skillsDir, "my-own-skill", "SKILL.md");
  writeConfig(home, {
    mcp: { servers: { keep: { type: "http", url: "http://127.0.0.1:9/mcp" } } },
    skillOverrides: {
      [appSkillMd]: { enable: false },
      [userBackupSkillMd]: { enable: false },
      [otherSkillMd]: { enable: false },
    },
    skills: {
      enabled: true,
      roots: ["/keep/roots"],
      [appSkillMd]: { enable: false },
      [userBackupSkillMd]: { enable: false },
    },
    skill: {
      [appSkillMd]: { enable: false },
      [otherSkillMd]: { enable: false },
    },
  });
  return {
    appSkillMd,
    userBackupSkillMd,
    otherSkillMd,
    configFile: join(home, ".zcode", "cli", "config.json"),
  };
}

try {
  // ── 1. 十七份随行技能静态规范与正文要点 ──────────────────────────────────

  test("十七份随行技能目录、references、文件头（name/description/when_to_use）与行数上限", () => {
    const dirs = readdirSync(cliSkillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    assert.deepEqual(dirs, EXPECTED_SKILLS);

    assert.ok(existsSync(join(cliSkillsRoot, "cli-python", "references", "errors-and-packages.md")));
    assert.ok(existsSync(join(cliSkillsRoot, "cli-ffmpeg", "references", "recipes-and-limits.md")));

    for (const name of EXPECTED_SKILLS) {
      const content = readFileSync(join(cliSkillsRoot, name, "SKILL.md"), "utf8");
      assert.match(content, new RegExp(`^---\\nname: ${escapeRegExp(name)}\\n`), `${name}：name 要和目录名一致`);
      const head = content.match(/^---\n([\s\S]*?)\n---\n/);
      assert.ok(head, `${name}：缺少 frontmatter`);
      const lines = head[1].split("\n").filter((line) => line.trim());
      const keys = lines.map((line) => line.slice(0, line.indexOf(":")));
      assert.deepEqual(keys, ["name", "description", "when_to_use"], `${name}：文件头要有 name / description / when_to_use`);
      for (const key of ["description", "when_to_use"]) {
        const line = lines.find((item) => item.startsWith(`${key}:`)) ?? "";
        assert.match(line, new RegExp(`^${key}: ".+"$`), `${name}：${key} 要是非空单行双引号串`);
      }
      const descLine = lines.find((item) => item.startsWith("description:")) ?? "";
      const descValue = descLine.slice("description:".length).trim().slice(1, -1);
      assert.ok(descValue.length <= 250, `${name}：description 超过 250 字符（${descValue.length}）`);
      assert.match(descValue, /[A-Za-z]{2,}/, `${name}：description 要含英文触发词`);
    }

    const mdFiles = walkFiles(cliSkillsRoot).filter((rel) => rel.endsWith(".md"));
    assert.ok(mdFiles.length >= 19, "应当至少有 17 份 SKILL.md + 2 份 references");
    for (const rel of mdFiles) {
      const text = readFileSync(join(cliSkillsRoot, rel), "utf8");
      const count = text.split("\n").length;
      assert.ok(count <= 350, `${rel} 有 ${count} 行，超过 350`);
      assert.ok(!text.includes("/Users/"), `${rel} 里有本机路径`);
      // 设备型号词：允许环境变量名 ZCODE_P26_APP_DIR（里面的 P26 不是机型词）。
      assert.ok(!/(?<!ZCODE_)P26|Redmi|HyperOS/i.test(text), `${rel} 里有设备型号`);
      assert.ok(!text.includes("cli_install"), `${rel} 里不该再提 cli_install`);
    }
  });

  test("有交付说明的随行技能统一走 present_file，白名单外产物不伪装成卡片", () => {
    const names = [
      "cli-curl", "cli-dart", "cli-dotnet", "cli-ffmpeg", "cli-imagemagick", "cli-latex", "cli-libtv",
      "cli-octave", "cli-pandoc", "cli-php", "cli-python", "cli-r", "cli-rust", "cli-sqlline", "cli-ssh",
    ];
    for (const name of names) {
      const content = readFileSync(join(cliSkillsRoot, name, "SKILL.md"), "utf8");
      assert.ok(content.includes("present_file"), `${name} 没有接显式交付工具`);
    }
    for (const [name, boundary] of [
      ["cli-imagemagick", "TIFF/PSD"],
      ["cli-pandoc", "epub / odt"],
      ["cli-rust", "二进制"],
      ["cli-dotnet", "二进制"],
    ]) {
      assert.ok(readFileSync(join(cliSkillsRoot, name, "SKILL.md"), "utf8").includes(boundary), `${name} 缺少白名单外交付说明`);
    }
  });

  test("cli-libtv：包含迁入的 libtv 专属命令、登录流、证书、窄权限与开关关闭指引", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-libtv", "SKILL.md"), "utf8");
    for (const needed of [
      "libtv status",
      "libtv login web",
      "libtv login phone",
      "libtv logout",
      "libtv download",
      "zc-tool run",
      "cc libtv",
      "builtin",
      "转递",
      "cli_serve",
      ".libtv/project.json",
      "--watermark",
      "libtv-login.log",
      "SSL_CERT_FILE",
      "cli-certs/cacert.pem",
      "严禁关闭证书校验",
      "Download",
      "设置 → CLI",
      "不要换路子",
    ]) {
      assert.ok(text.includes(needed), `cli-libtv 缺少「${needed}」`);
    }
  });

  test("cli-python：CA 证书已提供、pip --user + PYTHONUSERBASE、开关关闭指引、清除旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-python", "SKILL.md"), "utf8");
    const ref = readFileSync(join(cliSkillsRoot, "cli-python", "references", "errors-and-packages.md"), "utf8");
    for (const needed of [
      "python -m pip install --user --only-binary=:all:",
      "PYTHONUSERBASE",
      "PIP_NO_CACHE_DIR=1",
      "py-ext",
      "bin/pip",
      "/bin/sh",
      "zc-tool run",
      "cc python",
      "ctypes.CDLL",
      "builtin",
      "转递",
      "cli_serve",
      "SSL_CERT_FILE",
      "REQUESTS_CA_BUNDLE",
      "cli-certs/cacert.pem",
      "urllib",
      "严禁关闭",
      "省着用",
      "大活优先",
      "12 GB",
      "Download",
      "设置 → CLI",
      "换路子",
      "cli-php",
      "composer.json",
      "cli-dotnet",
      "cli-imagemagick",
      "cli-ocr",
      "cli-latex",
      "子项",
      "UTC",
      "zoneinfo",
      "zcode_pdb",
      "runtime=\"external\"",
      "pdb_start",
      "不自动切换",
      "python -m pdb",
      "py-ext",
      "类型和 id 摘要",
    ]) {
      assert.ok(text.includes(needed), `cli-python 缺少「${needed}」`);
    }
    for (const stale of [
      "不要用 `pip install --user`",
      "--target",
      "PYTHONPATH=\"$PY_EXT",
      "默认会报 `CERTIFICATE_VERIFY_FAILED`",
      "urllib 找不到 `/etc/ssl/cert.pem`",
      "安卓没有 `/bin/sh`",
      "安卓上没有 `/bin/sh`",
      "安卓无 `/bin/sh`",
      "反复调试的短脚本，直接内核",
    ]) {
      assert.ok(!text.includes(stale), `cli-python 里还有草稿旧说法：「${stale}」`);
    }
    assert.ok(ref.includes("PYTHONUSERBASE") && ref.includes("--user"), "errors-and-packages.md 要同步成 --user / PYTHONUSERBASE");
    assert.ok(!ref.includes('PYTHONPATH="$(zc_project_cache)/py-ext"'), "errors-and-packages.md 不该再要求手设 PYTHONPATH");
  });

  test("cli-ffmpeg：CA 证书已提供、无 ffprobe、字幕铁律、4K 内存预警、媒体 15 个处理工具 + media_status/media_cancel 共 17 个 MCP 工具、开关关闭指引、清除旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-ffmpeg", "SKILL.md"), "utf8");
    for (const needed of [
      "没有 `ffprobe`",
      "ffmpeg（外置）",
      "15 个处理工具",
      "media_status",
      "media_cancel",
      "17 个 MCP 工具",
      "SSL_CERT_FILE",
      "cli-certs/cacert.pem",
      "-tls_verify 0",
      "fontfile=",
      "fontsdir=/system/fonts",
      "force_style=",
      "12 GB",
      "-threads 2",
      "省着用",
      "大活优先",
      "Download",
      "设置 → CLI",
      "换路子",
      "cli-imagemagick",
      "zc-tool run",
      "cc ffmpeg",
      "builtin",
      "转递",
      "cli_serve",
      ".zcode/artifacts/ffmpeg/",
    ]) {
      assert.ok(text.includes(needed), `cli-ffmpeg 缺少「${needed}」`);
    }
    for (const stale of [
      "只处理本地文件",
      "不能直接安全拉取 HTTPS 流",
      "默认 OpenSSL 校验必然失败",
      "$TMPDIR/",
      "15 个媒体工具",
      "PATH 里没有",
    ]) {
      assert.ok(!text.includes(stale), `cli-ffmpeg 里还有草稿旧说法：「${stale}」`);
    }
    const ffmpegRef = readFileSync(join(cliSkillsRoot, "cli-ffmpeg", "references", "recipes-and-limits.md"), "utf8");
    assert.ok(!ffmpegRef.includes("$TMPDIR/"), "recipes-and-limits.md 里还有 $TMPDIR/ 模板");
    assert.ok(ffmpegRef.includes(".zcode/artifacts/ffmpeg/"), "recipes-and-limits.md 要改成工作区路径");
  });

  test("cli-curl：版本与来源、只有开关、证书铁律、.curlrc 硬规矩、代理与 DNS 边界、清除旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-curl", "SKILL.md"), "utf8");
    for (const needed of [
      "7.74.0",
      "Debian 11 的官方软件包",
      "没有档位",
      "64 MB",
      "没有运行期看门狗",
      "没有专属依赖子目录",
      "curl（外置）",
      "curl -q ",
      "\"args\": [\"-q\", ",
      ".curlrc",
      "严禁 `-k` / `--insecure`",
      "--max-time",
      "不主动访问内网和回环地址",
      "SSL_CERT_FILE",
      "cli-certs/cacert.pem",
      "`-6` 解析不了",
      "127.0.0.1",
      "没有 HTTP/3",
      "ALL_PROXY",
      "命令底线",
      "Download",
      "设置 → CLI",
      "换路子",
      "退出码 60",
      "退出码 77",
      "zc-tool run",
      "cc curl",
      "builtin",
      "白名单不含 curl",
      "转递",
    ]) {
      assert.ok(text.includes(needed), `cli-curl 缺少「${needed}」`);
    }
    for (const stale of ["depsSubdir", "省着用", "大活优先", "待填", "不传 `ALL_PROXY`", "两档", "没有项目依赖目录"]) {
      assert.ok(!text.includes(stale), `cli-curl 里还有草稿旧说法：「${stale}」`);
    }
  });

  test("cli-rust：体积与内存写明、cargo run / test 的口径、rust-cache、证书铁律、只有开关、清除旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-rust", "SKILL.md"), "utf8");
    for (const needed of [
      "cargo test --tests",
      "rust-cache",
      "SSL_CERT_FILE",
      "严禁关闭证书校验",
      "cli-certs/cacert.pem",
      "500 MB",
      "181 MB",
      "12 GB",
      "18%",
      "3 GB",
      "并行度默认是 1",
      "\"program\": \"cargo\"",
      "\"program\": \"rustc\"",
      "Download",
      "设置 → CLI",
      "换路子",
      "`rustup`",
      "`rustfmt`",
      "`clippy`",
      "`rust-docs`",
      "`*-sys`",
      "zc-tool run",
      "bin/cargo-shim",
      "bin/rustc-shim",
      "build.rs",
      "cc rust",
      "cdylib",
      "builtin",
      "转递",
    ]) {
      assert.ok(text.includes(needed), `cli-rust 缺少「${needed}」`);
    }
    for (const stale of ["落地前", "落地后", "尚未落地", "CHECK_REVOKE", "-j 2", "112 MB", "是现有外置工具里最大的"]) {
      assert.ok(!text.includes(stale), `cli-rust 里还有草稿旧说法：「${stale}」`);
    }
  });

  test("cli-jdk：入口与 -m 映射、堆口径（固定 -Xmx1024m、给了堆参数就不补）、编码已由入口补好、jdk-cache、窄权限、与项目级 JDK 17 的分工、清除旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-jdk", "SKILL.md"), "utf8");
    for (const needed of [
      "196 MB",
      "346 MB",
      "12 GB",
      "jdk -version",
      "jdk-javac",
      "jdk-jar",
      "jdk-javap",
      "jdk-javadoc",
      "jdk-jmod",
      "jdk-jlink",
      "jdk-keytool",
      "jdk-jshell",
      "jdk javac",
      "不可用",
      "zc_cli",
      "只认主程序",
      "bin/javac",
      "application home",
      "\"program\": \"jdk-javac\"",
      "-Xmx1024m",
      "-Xms",
      "-XX:MaxRAM",
      "档位只是",
      "-Dstdout.encoding=UTF-8",
      "已经补",
      "UTF-8 locale",
      "jdk-cache",
      "GRADLE_USER_HOME",
      "MAVEN_OPTS",
      "ANDROID_USER_HOME",
      "gradle-home",
      "maven-repository",
      "android-home",
      "项目管理",
      "JDK 17",
      "不接管",
      "45% 内存预算",
      "3 GB",
      "Download",
      "设置 → CLI",
      "严禁关闭证书校验",
      "退出码",
      "126",
      "127",
      "124 / 125",
      "zc-tool run",
      "run --program bin/java",
      "LC_ALL=C.UTF-8",
      "cc jdk",
      "jdk-javac -h",
      "System.load",
      "ProcessBuilder",
      "builtin",
      "转递",
      "java-projects",
      "<App>/files/bin:/system/bin:/system/xbin",
      "`files/bin` 有这些命令",
      "`builtin` 也不是自动拦截器",
      "Gradle 调 `node` 不会自动走 `builtin`",
      "`files/bin/node`",
      "builtin node",
      "zcode_jdb",
      "jdb_start",
      "jdb_break",
      "jdb_continue",
      "jdb_locals",
      "jdb_print",
      "jdb_threads",
      "runtime=\"external\"",
      "server=n",
      "不自动回退",
      "breakpointWarnings",
    ]) {
      assert.ok(text.includes(needed), `cli-jdk 缺少「${needed}」`);
    }
    // 草稿里的旧说法不许再出现：堆不是「按档位给」（档位只是建议，入口固定补 -Xmx1024m）；编码参数入口已经补了，不用用户加。
    for (const stale of ["堆由入口按档位", "堆由入口按 45%", "输出中文要加 `-Dstdout.encoding=UTF-8`", "cli_install", "/Users/", "工具进程 PATH 没有 `files/bin`", "Gradle 调 `node` 已由 `builtin` 覆盖", "PATH 里没有"]) {
      assert.ok(!text.includes(stale), `cli-jdk 里还有草稿旧说法：「${stale}」`);
    }
  });

  test("cli-dart：版本钉死 3.13.7、唯一入口 dart、pub 源设死且改不了、git 依赖的 PATH 与权限边界、compile exe 的产物在工作区里经启动器跑、1.5 GB 看门狗、只有开关、清除旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-dart", "SKILL.md"), "utf8");
    for (const needed of [
      "3.13.7",
      "3.14",
      "glibc 2.32–2.34",
      "装了也跑不起来",
      "226 MB",
      "644 MB",
      "12 GB",
      "dart <子命令>",
      "不给 `program`",
      "zc_cli",
      "dart compile exe",
      "当前工作区里",
      "经启动器",
      "PUB_HOSTED_URL",
      "https://pub.flutter-io.cn",
      "改不了",
      "pub-cache",
      "PUB_CACHE",
      "项目依赖",
      "项目管理",
      "<App>/files/bin:/system/bin:/system/xbin",
      "`files/bin` 里有 `git`",
      "PATH 可见不等于跨 bionic/glibc 或权限都能直接调",
      "`builtin` 也不是自动拦截器",
      "`dart pub` 不会自动改走它",
      "中文文件名",
      "没有两档",
      "512 MB",
      "1.5 GB",
      "退出码 125",
      "zc-tool run",
      "cc dart",
      "DynamicLibrary.open",
      "builtin",
      "转递",
      "Download",
      "设置 → CLI",
      "换路子",
      "SSL_CERT_FILE",
      "cli-certs/cacert.pem",
      "严禁关闭证书校验",
      "退出码",
      "126",
      "127",
      "124 / 125",
    ]) {
      assert.ok(text.includes(needed), `cli-dart 缺少「${needed}」`);
    }
    // Dart 没有档位、也没有 passthrough：别的工具的词和旧的工具家缓存说法不该出现在它这份里。
    for (const stale of ["省着用", "大活优先", "待填", "depsSubdir", "passthrough", "cli_install", "/Users/", ".pub-cache", "没有项目依赖目录", "pub 缓存在工具的家", "工具的 PATH 里没有 `git`", "PATH 里没有 `git`", "只有系统 PATH", "这里拿不到", "`builtin` **不改工具 PATH**"]) {
      assert.ok(!text.includes(stale), `cli-dart 里不该出现：「${stale}」`);
    }
  });

  test("cli-octave：是开源的 GNU Octave 不是 MATLAB、只有 octave 一个入口、只算不画（图交给 matplotlib）、用不了的函数、装不了包、设死的环境变量、中文、256 MB / 1.5 GB、只有开关、界面名「科学计算（外置）」、8 GB、清除别的工具的词", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-octave", "SKILL.md"), "utf8");
    for (const needed of [
      "6.2.0",
      "GNU Octave",
      "不是 MATLAB",
      "MATLAB",
      "只算不画",
      "matplotlib",
      "`octave`",
      "octave --eval",
      "不给 `program`",
      "`glpk`",
      "`linprog`",
      "`pkg install`",
      "csvwrite",
      "OCTAVE_HOME",
      "OCTAVE_EXEC_HOME",
      "LC_ALL=C.UTF-8",
      "256 MB",
      "45%",
      "1.5 GB",
      "退出码 125",
      "files/cli-home/octave",
      "整个存储",
      "Download",
      "设置 → CLI",
      "换路子",
      "「科学计算（外置）」",
      "8 GB",
      "UTC",
      "时区",
      "zc-tool run",
      "cc octave",
      "Octave 开发包",
      "C++ ABI",
      "builtin",
      "转递",
      "没有 scipy",
    ]) {
      assert.ok(text.includes(needed), `cli-octave 缺少「${needed}」`);
    }
    // 没有档位、不编译、没有 passthrough：这些别的工具的词不该出现在它那份里；调研稿里的旧做法和旧的内存数字不许留。
    for (const stale of ["省着用", "大活优先", "待填", "passthrough", "cli_install", "/Users/", "12 GB", "octave-shim", "jvm", "gnuplot-shim", "MATLAB（外置）", "numpy / pandas / scipy", "没有项目依赖目录"]) {
      assert.ok(!text.includes(stale), `cli-octave 里不该出现：「${stale}」`);
    }
  });

  test("cli-ssh：OpenSSH 10.0p2 / 只能密钥认证与无伪终端 / 只能 IPv4 / 密钥在工具的家 / ssh-keygen 生成与公钥给用户 / known_hosts 与 accept-new / scp 与 sftp / 端口转发 / git 走 SSH / 风险与护栏 / 窄权限", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-ssh", "SKILL.md"), "utf8");
    for (const needed of [
      "OpenSSH",
      "10.0p2",
      "Debian 13",
      "18 个",
      "5 MB",
      "15 MB",
      "glibc 2.41",
      "只能密钥认证",
      "没有交互终端",
      "伪终端",
      "只能连 IPv4",
      "IPv4",
      "files/cli-home/ssh",
      ".ssh",
      "ssh-keygen -t ed25519",
      "ssh-keygen -y -f",
      "公钥",
      "known_hosts",
      "StrictHostKeyChecking=accept-new",
      "ssh-copy-id",
      "scp",
      "sftp",
      "-S",
      "files/cli/ssh/bin/ssh",
      "-L",
      "-R",
      "-D",
      "GIT_SSH_COMMAND",
      "GIT_SSH_VARIANT",
      "libzctool.so run ssh",
      "git@github.com",
      "ssh://",
      "私钥",
      "外传",
      "restrict",
      "from=",
      "authorized_keys",
      "护栏管文件",
      "不管网络",
      "远端权限",
      "64 MB",
      "Download",
      "设置 → CLI",
      "换路子",
      "退出码 126",
      "退出码 255",
      "zc-tool run",
      "cc ssh",
      "builtin",
      "转递",
      "版本钉死",
      "17 个",
    ]) {
      assert.ok(text.includes(needed), `cli-ssh 缺少「${needed}」`);
    }
    // 1.7.7 加了 Pandoc（外置），外置工具清单从 16 个到 17 个：旧数字不许留。
    for (const stale of ["省着用", "大活优先", "cli_install", "/Users/", "Redmi", "HyperOS", "12 GB", "没有项目依赖目录", "外置工具清单共 16 个", "16 个"]) {
      assert.ok(!text.includes(stale), `cli-ssh 里不该出现：「${stale}」`);
    }
    assert.ok(!/(?<!ZCODE_)P26/i.test(text), "cli-ssh 里不该出现设备型号词");
  });

  test("cli-r：版本与来源、两个入口 r / r-script 的写法（--args）、没有编译器/纯 R 包未验证、版本以机器为准、出图存文件不开窗口、外部命令只调系统自带的、设死的环境变量与 r-lib、中文、1.5 GB 看门狗、只有开关、界面名「R工程（外置）」、8 GB、清除别的工具的词", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-r", "SKILL.md"), "utf8");
    for (const needed of [
      "4.5.1",
      "Debian 11",
      "15 个推荐包",
      "`r`",
      "`r-script`",
      "`R --slave --no-echo -f`",
      "`--args`",
      "commandArgs(trailingOnly = TRUE)",
      "不给 `program`",
      "\"program\": \"r-script\"",
      "zc_cli",
      "install.packages()",
      "没有编译器",
      "packageVersion(",
      "不要凭记忆报版本号",
      "`system()` / `system2()` / `pipe()`",
      "/bin/sh",
      "`parallel::mclapply`",
      "makeCluster()",
      // 出图（2026-12-17 真机实测）：cairo 一族都能出、中文直接能显示；pdf() 设备不用系统字体，图里不能有中文。
      "`png()` / `jpeg()` / `tiff()` / `bmp()` / `svg()` / `cairo_pdf()`",
      "中文直接能显示",
      "cairo_pdf()",
      "RtmpXXXXXX: No such file or directory",
      "下载约 **86 MB**、装好约 **146 MB**",
      "dev.off()",
      "`pdf()`",
      "`x11()`",
      "`tcltk`",
      "DejaVu",
      "Rplots.pdf",
      "当前工作区",
      "`R_HOME`",
      "`R_SHARE_DIR`",
      "`R_LIBS_SITE`",
      "`R_LIBS_USER`",
      "`FONTCONFIG_PATH`",
      "`LC_ALL=C.UTF-8`",
      "改不了",
      "中文文件名",
      "没有两档",
      "512 MB",
      "45%",
      "1.5 GB",
      "退出码 125",
      "files/cli-home/r",
      "整个存储",
      "Download",
      "设置 → CLI",
      "换路子",
      // 界面名和内存提醒跟着清单走（1.7.0 定「R工程（外置）」、8 GB）。
      "「R工程（外置）」",
      "r-lib",
      "项目管理",
      "纯 R 包安装未真机验证",
      "需要编译的包",
      "8 GB",
      // 第四节的标题说的是实话：system() 能用，只是子进程只有整机护栏（2026-12-17 真机实测）。
      "外部命令只调系统自带的，PSOCK 集群用不了",
      "整机护栏",
      "UTC",
      "时区",
      "退出码",
      "126",
      "127",
      "124 / 125",
      "zc-tool run",
      "run --program usr/lib/R/bin/exec/R",
      "cc r",
      "dyn.load",
      ".C",
      ".Call",
      "builtin",
      "转递",
    ]) {
      assert.ok(text.includes(needed), `cli-r 缺少「${needed}」`);
    }
    // R 没有档位、不编译、也没有 passthrough：这些别的工具的词不该出现在它那份里；旧界面名和旧的内存数字不许留。
    for (const stale of ["省着用", "大活优先", "待填", "passthrough", "cli_install", "/Users/", "R（外置）", "12 GB", "调不了外部命令", "装不了新版本的包", "没有项目依赖目录"]) {
      assert.ok(!text.includes(stale), `cli-r 里不该出现：「${stale}」`);
    }
  });

  test("cli-php：Debian 13 官方包 / PHP 8.4.29、体积、gd 已带、只有一个入口 php、Composer 用官方 phar、composer-cache 项目依赖、只有开关、窄权限、证书与 DNS、时区默认 UTC、exec 走 /bin/sh、不可用的功能和退出码、内存数字、清除别的工具的词和旧说法", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-php", "SKILL.md"), "utf8");
    for (const needed of [
      "PHP 8.4",
      "8.4.29",
      "Debian 13",
      "第二套 glibc",
      "glibc 2.41",
      "下载约 35 MB、装好约 111 MB",
      "`gd`",
      "`php`",
      "php -m",
      "php composer.phar",
      "COMPOSER_CACHE_DIR",
      "composer-cache",
      "项目依赖",
      "只有开关、没有档位",
      "PHP（外置）",
      "窄权限",
      "PHP_INI_SCAN_DIR",
      "LC_ALL=C.UTF-8",
      "openssl.cafile",
      "curl.cainfo",
      "`mail()`",
      "System V IPC",
      "FFI 没开",
      "`memory_limit`",
      "120 秒",
      "600 秒",
      "200 KB",
      "126",
      "125",
      "一次只跑一个大活",
      "时区数据库",
      "默认时区是 UTC",
      "date_default_timezone_set",
      "`exec()`",
      "`shell_exec()`",
      "/bin/sh",
      "256 MB",
      "1 GB",
      "128M",
      "Download",
      "设置 → CLI",
      "换路子",
      "zc-tool run",
      "cli_serve",
      "cli_stop",
      "127.0.0.1",
      "PHP 开发包",
      "cc php",
      "builtin",
      "隔离家目录",
      "读不到用户的 git 凭据",
      "转递",
      "<App>/files/bin:/system/bin:/system/xbin",
      "`files/bin` 里有 `git`",
      "`/system/bin` 里有 `unzip`",
      "`builtin` **不是自动拦截器**",
      "Composer 不会自动改走 `builtin`",
      "显式写 `\"$ZCODE_NATIVE_DIR/libzctool.so\" builtin git",
    ]) {
      assert.ok(text.includes(needed), `cli-php 缺少「${needed}」`);
    }
    // 没有档位、不编译、没有 passthrough：这些别的工具的词不该出现在它那份里；
    // 旧草稿里的「gd 没带」说法不许留（gd 已经收了）。
    // 底座和体积已定稿（Debian 13 / PHP 8.4.29 / glibc 2.41 / 下载约 35 MB、装好约 111 MB），上面 needed 已经钉住。
    for (const stale of [
      "省着用",
      "大活优先",
      "两档",
      "待填",
      "passthrough",
      "cli_install",
      "/Users/",
      "gd 没带",
      "不能用 gd",
      "没有 `gd`",
      "ext-gd",
      "待对齐",
      "待真机核",
      "待定稿",
      "下载约 22 MB",
      "装好约 76 MB",
      "PHP 8.2",
      "Debian 12",
      "让它跟启动器传下来的 `TZ` 走",
      "没有项目依赖目录",
      "PATH 只有 `/system/bin:/system/xbin`",
      "没有 `git` / `unzip`",
      "Composer 调 `git` 已由第一批 `builtin` 覆盖",
      "已由第一批 `builtin` 覆盖",
      "PATH 里没有",
    ]) {
      assert.ok(!text.includes(stale), `cli-php 里不该出现：「${stale}」`);
    }
    // 内存数字 2026-12-18 已和用户对齐（256 MB / 1 GB / memory_limit 默认 128M），上面 needed 里已经钉住。
  });

  test("cli-imagemagick：ImageMagick 7.1.1 / 入口 imagemagick 与 8 个映射 / 和内置分工与两档 / 能补的格式与能力 / Ghostscript 与安全加固 / 8 GB / 窄权限与退出码，并排除别的工具的词", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-imagemagick", "SKILL.md"), "utf8");
    for (const needed of [
      "ImageMagick 7.1.1",
      "7.1.1",
      "Debian 13",
      "133 个格式模块",
      "Ghostscript",
      "imagemagick",
      "command not found",
      "convert",
      "identify",
      "mogrify",
      "composite",
      "montage",
      "compare",
      "conjure",
      "stream",
      "内置",
      "image_convert",
      "image_edit",
      "python_run",
      "Pillow",
      "省着用",
      "大活优先",
      "两档",
      "TIFF",
      "PSD",
      "ICO",
      "RAW",
      "SVG",
      "HEIC",
      "AVIF",
      "PDF",
      "透明通道",
      "蒙版",
      "一次只跑一个大活",
      "8 GB",
      "Download",
      "设置 → CLI",
      "换路子",
      "第二套 glibc",
      "没有专属依赖子目录",
      "不带编译器",
      "不编译扩展",
      "126",
      "127",
      "124 / 125",
      "512 MB",
      "1.5 GB",
      "真机验证过",
      "zc-tool run",
      "cc imagemagick",
      "不加载 `.so`",
      "builtin",
      "转递",
      // 1.7.7：17 个外置工具名额 + 统一 PDF 路由（普通 PDF 不先走 ImageMagick / Ghostscript）。
      "17 个外置工具名额",
      "document_screenshot",
      "PNG/JPEG/PPM",
      "复杂后处理",
      "PS / EPS",
      "Pandoc（外置）",
      "LaTeX（外置）",
    ]) {
      assert.ok(text.includes(needed), `cli-imagemagick 缺少「${needed}」`);
    }
    // 这是图像工具，不是数值计算；没有档位的数值工具词、别的工具的内部字段、旧的 ImageMagick 6 说法都不该出现。
    // 预留 512 MB / 看门狗 1.5 GB 已在上面 needed 里钉住；「约 X MB」这里不断言。
    for (const stale of [
      "科学计算", "12 GB", "6.9.11", "待填", "passthrough", "depsSubdir", "cli_install", "/Users/", "没有项目依赖目录",
      "16 个外置工具", "16个外置工具", "十六个外置工具", "读 PDF / PS / EPS", "SVG 转 PNG、读 PDF", "# 读 PDF 第一页转 PNG",
      "需要把 PDF 页面或 PS / EPS 转成图片时",
    ]) {
      assert.ok(!text.includes(stale), `cli-imagemagick 里不该出现：「${stale}」`);
    }
    assert.ok(!/(?<!image)magick/i.test(text), "cli-imagemagick 里不该再用 magick 当主入口");
  });

  test("1.7.7 外置名额与两档说明：17 个外置工具、恰好 6 个两档工具；无档位的 SSH / Pandoc 不进档位规则；glibc 2.41 与 RSS 注释口径准确", () => {
    // 所有 17 份随行技能都不再把外置工具名额写成 16；本机路径或历史 README 段落不属于这些文件。
    for (const name of EXPECTED_SKILLS) {
      const text = readFileSync(join(cliSkillsRoot, name, "SKILL.md"), "utf8");
      for (const stale of ["16 个外置工具", "16个外置工具", "十六个外置工具"]) {
        assert.ok(!text.includes(stale), `${name} 还写着旧外置工具名额：「${stale}」`);
      }
    }
    assert.equal(CATALOG.length, 17, "外置工具清单必须恰好 17 个");
    const twoModeNames = CATALOG.filter((entry) => Array.isArray(entry.modes) && entry.modes.length > 0).map((entry) => entry.name);
    assert.deepEqual(twoModeNames, ["python", "ffmpeg", "jdk", "imagemagick", "sqlline", "ocr"], "两档工具必须恰好是这 6 个");
    for (const entry of CATALOG) {
      for (const mode of ["necessary", "heavy"]) {
        if (twoModeNames.includes(entry.name)) assert.ok(modeRule(entry.name, mode).length > 0, `${entry.name} 的 ${mode} 档要有规则`);
        else assert.equal(modeRule(entry.name, mode), "", `${entry.name} 没有两档，modeRule 必须为空`);
      }
    }
    assert.equal(modeRule("ssh", "necessary"), "");
    assert.equal(modeRule("pandoc", "heavy"), "");

    const fakeApp = join(root, "tier-desc-app");
    mkdirSync(join(fakeApp, "files", "cli"), { recursive: true });
    const runDesc = toolDefinitions(fakeApp).find((tool) => tool.name === "cli_run").description;
    assert.ok(runDesc.includes("外置 Python、ffmpeg、JDK、ImageMagick、SQLLine 和 OCR（外置）各自和内置工具分工：按下面的档位说明选。"), "cli_run 的两档工具名单应恰好列出 6 个");
    const tierPhrase = runDesc.match(/外置 ([^。]+?)各自和内置工具分工：按下面的档位说明选/);
    assert.ok(tierPhrase, "找不到 cli_run 档位分工句");
    assert.ok(!tierPhrase[1].includes("SSH"), "档位分工句不能再把无档位的 SSH 列进去");
    assert.ok(!tierPhrase[1].includes("Pandoc"), "档位分工句不能把无档位的 Pandoc 列进去");

    const agentServer = readFileSync(join(engineDir, "cli", "agent-server.mjs"), "utf8");
    assert.ok(agentServer.includes("PHP / ImageMagick / C# / SSH / Pandoc 用 2.41"), "cli/agent-server.mjs 的 glibc 2.41 注释要包含 Pandoc");
    const broker = readFileSync(join(engineDir, "debug-broker.mjs"), "utf8");
    assert.ok(!broker.includes("broker 自己的 RSS"), "debug-broker.mjs 注释不能把各会话进程 RSS 汇总预算写成 broker 自身 RSS");
    assert.ok(broker.includes("不是 broker 进程自身 RSS") && broker.includes("VmRSS"), "debug-broker.mjs 注释应写明进程 VmRSS 汇总口径");
    const builtinMcpKt = readFileSync(join(engineDir, "..", "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "data", "BuiltinMcp.kt"), "utf8");
    assert.ok(!builtinMcpKt.includes("16 个外置工具名额") && builtinMcpKt.includes("17 个外置工具名额"), "BuiltinMcp.kt 注释外置名额应为 17");
  });

  test("cli-dotnet：微软官方 .NET 10 SDK 10.0.405 / 只有微软下载源 / NuGet 源已配好 / 常用流程 / 能做什么和做不到什么 / 12 GB / 只有开关", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-dotnet", "SKILL.md"), "utf8");
    for (const needed of [
      ".NET 10",
      "10.0.405",
      "10.0.16",
      "2028 年 11 月",
      "dotnet",
      "dotnet <子命令>",
      "只有微软",
      "NuGet",
      "nuget.org",
      "华为云",
      "NuGet.Config",
      "dotnet nuget list source",
      "dotnet new",
      "dotnet build",
      "dotnet run",
      "dotnet test",
      "dotnet publish",
      "ASP.NET Core",
      "xUnit",
      "NUnit",
      "MSTest",
      "WinForms",
      "WPF",
      "MAUI",
      "Blazor",
      "NativeAOT",
      "dotnet watch",
      "600 秒",
      "12 GB",
      "只有开关",
      "没有档位",
      "NUGET_PACKAGES",
      "NUGET_HTTP_CACHE_PATH",
      "nuget",
      "项目依赖",
      "会编译",
      "当前工作区里直接跑",
      "第二套 glibc",
      "Download",
      "设置 → CLI",
      "换路子",
      "126",
      "127",
      "124 / 125",
      "一次只跑一个大活",
      "768 MB",
      "2 GB",
      "真机验证过的",
      "zc-tool run",
      "cc dotnet",
      "DllImport",
      "NativeLibrary.Load",
      "Process.Start",
      "Exec",
      "builtin",
      "转递",
      "cli_serve",
      "ILCompiler",
      "clang",
    ]) {
      assert.ok(text.includes(needed), `cli-dotnet 缺少「${needed}」`);
    }
    // 没有两档、没有专属依赖子目录、没有 passthrough：别的工具的词和内部字段名不该出现在这份里；
    // 预留 768 MB / 看门狗 2 GB 已在上面 needed 里钉住；「约 X MB」这里不断言。
    for (const stale of ["省着用", "大活优先", "两档", "待填", "passthrough", "depsSubdir", "cli_install", "/Users/", "没有项目依赖目录"]) {
      assert.ok(!text.includes(stale), `cli-dotnet 里不该出现：「${stale}」`);
    }
  });

  test("cli-sqlline：SQLLine 1.12.0 / JDBC 控制台 / 借外置 JDK 运行 / 非交互 -e 与 -f / 默认值与 SQLite / MySQL / PostgreSQL 连接 / 输出格式与元命令 / 做不到的事 / 窄权限与退出码 / 真机验证结果", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-sqlline", "SKILL.md"), "utf8");
    for (const needed of [
      "SQLLine 1.12.0",
      "JDBC",
      "SQLite",
      "sqlite-jdbc 3.55.0.0",
      "SQLite 3.55.0",
      "mysql-connector-j 8.4.0",
      "postgresql 42.7.15",
      "BSD-3-Clause",
      "Apache-2.0",
      "GPL-2.0 with FOSS License Exception",
      "BSD-2-Clause",
      "JDK（外置）",
      "可选子项",
      "bin/java",
      "19 MB",
      "20 MB",
      "12 GB",
      "省着用",
      "大活优先",
      "python_run",
      "sqlite3",
      "cli_run",
      "zc_cli",
      "sqlline",
      "-d org.sqlite.JDBC",
      "jdbc:sqlite:",
      "-d com.mysql.cj.jdbc.Driver",
      "jdbc:mysql://",
      "allowPublicKeyRetrieval=true",
      "-d org.postgresql.Driver",
      "jdbc:postgresql://",
      "sslmode=require",
      "账号和密码由用户提供",
      "-n",
      "-p",
      "没有在真机上连过",
      "mode=ro",
      "journal_mode=WAL&busy_timeout=5000",
      "SQLITE_READONLY",
      "-e",
      "-f",
      "sqlline>",
      "交互模式",
      "只能非交互",
      "--outputformat=table",
      "csv",
      "tsv",
      "json",
      "vertical",
      "xmlattrs",
      "xmlelements",
      "ansiconsole",
      "--maxWidth=200",
      "--maxWidth=120",
      "--connectInteractionMode=notAskCredentials",
      "--isolation=TRANSACTION_SERIALIZABLE",
      "--silent=true",
      "-Xmx256m",
      "-Dorg.jline.terminal.jna=false",
      "-Dorg.jline.terminal.jansi=false",
      "-Dorg.jline.terminal.exec=false",
      "-Dorg.jline.terminal.dumb=true",
      "-Dorg.sqlite.lib.path=",
      "!tables",
      "!columns",
      "!indexes",
      "!primarykeys",
      "!exportedkeys",
      "!importedkeys",
      "!schemas",
      "!dbinfo",
      "!typeinfo",
      "!outputformat csv",
      "sqlite_version()",
      "3.55.0",
      "FTS5",
      "trigram",
      "compile_options",
      "!import",
      "MySQL",
      "PostgreSQL",
      "--version",
      "--help",
      "--terminal",
      "200 KB",
      "600 秒",
      "256 MB",
      "1 GB",
      "一次只跑一个大活",
      "files/cli-home/sqlline",
      "Download",
      "设置 → CLI",
      "117.8 MB",
      "0.50–1.10 秒",
      "退出码",
      "126",
      "127",
      "124 / 125",
      "zc-tool run --program bin/java sqlline",
      "runtime: jdk",
      "requires: jdk",
      "17 个",
      "cc sqlline",
      "builtin",
      "转递",
    ]) {
      assert.ok(text.includes(needed), `cli-sqlline 缺少「${needed}」`);
    }
    // 旧的「只带 SQLite 一个驱动」说法和旧的 15 / 16 MB 数字都清掉了；别的内置工具词、本机路径、管理工具名不许混进来。
    // 1.7.7 加了 Pandoc（外置），外置工具清单从 16 个到 17 个：旧数字不许留。
    for (const stale of ["只带 SQLite 一个驱动", "连不了 MySQL", "只带了 SQLite", "15 MB", "16 MB", "cli_install", "/Users/", "待填", "passthrough", "depsSubdir", "待真机核", "没有项目依赖目录", "外置工具清单共 16 个", "16 个"]) {
      assert.ok(!text.includes(stale), `cli-sqlline 里不该出现：「${stale}」`);
    }
  });

  test("cli-ocr：OCR（外置）PP-OCRv6 small 本地模型不联网、Python 卡片子项、ocr-site 项目依赖、--program 与 cc ocr 127", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-ocr", "SKILL.md"), "utf8");
    for (const needed of [
      "OCR（外置）", "PP-OCRv6 small", "本地模型", "不联网", "不用 OpenCV",
      "Python（外置）", "卡片下的子项", "先装好并打开", "bin/python3.13",
      "ZCODE_CLI_DEPS", "ocr-site", "site-packages", "167 MB", "1600", "PDF", "document_screenshot",
      "zc-tool run", "run --program bin/python3.13 ocr", "$ZCODE_NATIVE_DIR/libzctool.so",
      "cc ocr", "127", "builtin", "转递", "钉死", "不升版", "768 MB", "120 秒", "600 秒", "126", "125", "124", "项目依赖",
      // 读取与截图路径范围区分 + OCR 的 PDF/ImageMagick 路由（普通 PDF 优先 pdftoppm / document_screenshot）。
      "file-guard", "秘密/受保护目录规则", "没有固定四根限制", "普通 PDF 不默认走 ImageMagick", "复杂后处理", "pdftoppm",
    ]) {
      assert.ok(text.includes(needed), `cli-ocr 缺少「${needed}」`);
    }
    for (const stale of ["175 MB", "没有项目依赖目录", "/Users/", "cli_install", "Redmi", "HyperOS", "扫描页先用 document_screenshot 或 ImageMagick"]) {
      assert.ok(!text.includes(stale), `cli-ocr 里不该出现：「${stale}」`);
    }
    assert.ok(!/(?<!image)magick\b/i.test(text), "cli-ocr 里不该教裸 magick 命令");
  });

  test("cli-latex：LaTeX（外置）XeLaTeX+ctex、TeX Live 2020、Python 卡片子项、latex-texmf、缺宏包限制、--program 与 cc latex 127", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-latex", "SKILL.md"), "utf8");
    for (const needed of [
      "LaTeX（外置）", "XeLaTeX", "ctex", "Fandol", "TeX Live 2020", "不升版",
      "Python（外置）", "卡片下的子项", "先装好并打开", "latex-texmf", "87 MB", "90,840,016", "pzdr.tfm", "6,241",
      "tikz", "tcolorbox", "enumitem", "biblatex", "shell-escape", "\write18", "不联网",
      "zc-tool run", "run --program bin/python3.13 latex", "$ZCODE_NATIVE_DIR/libzctool.so",
      "cc latex", "127", "builtin", "转递", "$TMPDIR", "项目管理", "512 MB", "1.5 GB", "退出码",
    ]) {
      assert.ok(text.includes(needed), `cli-latex 缺少「${needed}」`);
    }
    for (const stale of ["90.8 MB", "90.8", "175 MB", "没有项目依赖目录", "/Users/", "cli_install", "待填"]) {
      assert.ok(!text.includes(stale), `cli-latex 里不该出现：「${stale}」`);
    }
  });

  test("cli-pandoc：Pandoc（外置）3.1.11.1 / Debian 13 官方包、独立工具只有开关、工作区工作链（文档 / lint / 截图 / PDF / 浏览器）、中文 PDF 两段式（--template=zcode + Fandol，再 latex build）、默认模板缺 lmodern、不用 pypandoc / 静态 musl / JSON filter / --pdf-engine、512 MB / 3 GB", () => {
    const text = readFileSync(join(cliSkillsRoot, "cli-pandoc", "SKILL.md"), "utf8");
    for (const needed of [
      "Pandoc（外置）", "Pandoc 3.1.11.1", "Debian 13", "独立工具", "只有开关、没有档位", "27 MB", "206 MB", "glibc 2.41",
      // 工作链：工作区输入输出 → 回读 / 自检 / 截图 / 图片型 PDF / 内置浏览器。
      "当前工作区", "read_document", "docx_lint", "pptx_lint", "document_screenshot", "document_pdf", "browser_open", "cli-ocr", "cli-imagemagick", "cli-python",
      // 中文 PDF：两段式，默认模板缺 lmodern，专用模板配好 Fandol；不能直接 --pdf-engine。
      "不能直接出 PDF", "--template=zcode", "-V CJKmainfont=FandolSong-Regular.otf", "latex build", "lmodern", "FandolSong-Bold.otf", "FandolKai-Regular.otf",
      "--pdf-engine=xelatex", "cli-latex", "SVG 先转 PNG",
      // 边界：不用 pypandoc / 静态 musl / JSON filter；严禁关证书校验。
      "pypandoc", "静态 musl", "JSON filter", "--no-check-certificate", "SSL_CERT_FILE", "cli-certs/cacert.pem",
      "pandoc server",
      // 子进程边界修正：Lua filter 只准进程内 libc 窄权限下的纯 AST；os.execute / io.popen / pandoc.pipe / 外部 --filter 全部禁用，
      // 不再要求「/bin/sh 存在」的旧文字契约，也不保证能拉起 bionic 子进程或一定失败；即使能起来也不继承窄权限、不是安全边界。
      "liblua5.4.so.0", "libzcguard31.so", "libzcguard.so", "bionic", "os.execute", "io.popen", "pandoc.pipe", "--lua-filter", "--filter",
      "全部禁用", "一律禁用", "行为不保证、可能直接失败", "未做真机实测", "不保证能成功拉起 bionic", "也不武断保证一定失败",
      "模型使用规则", "代码没有硬阻断", "若违规调用真的拉起了 bionic", "顶层护栏范围", "其他 App 项目",
      "不继承 Pandoc 的 glibc 窄权限", "安全边界", "编译字符串", "安卓没有 `/bin/sh`", "路径重写", "进程内纯 Pandoc AST", "纯进程内",
      "package.loadlib", "DT_NEEDED", "libgmp.so.10", "libyaml-0.so.2", "ld-2.41.so", "没带 C 开发头", "换路子",
      // 审查修正 2：用户模板放当前工作区显式路径，不放模型读写不到的工具家、不加 --data-dir、不改工具数据目录。
      "./templates/my.latex", "--reference-doc=templates/ref.docx", "--csl=templates/ref.csl", "--defaults=defaults/pandoc.yaml",
      "--metadata-file=templates/meta.yaml", "--lua-filter", "User data directory", "模型读写不到",
      // 审查修正 3：read_document 默认模式读正文；mode="outline" 只给结构，PDF outline 只报页数不抽字。
      "mode=\"auto\"", "mode=\"outline\"", "只报页数", "一行文字都不抽", "一行字都不抽",
      // 审查修正 4：read_document/lint 无固定四根（按继承 file-guard 与秘密/受保护规则），固定四根只属于截图/PDF；两者服务归属分开。
      "zcode-documents", "zcode-browser", "mcp__zcode_documents__", "mcp__zcode_browser__", "图片型 PDF", "固定四个可读根",
      "没有固定四根限制", "file-guard", "秘密/受保护目录规则", "只有 `document_screenshot` / `document_pdf` 受这个固定四根限制",
      // Pandoc 无 xlsx writer（xlsx 来自 openpyxl / 内置表格工具）与 ImageMagick 真实入口 / PDF 路由。
      "Pandoc 没有 xlsx writer", "openpyxl", "xlsx_lint", "不传 `program`", '"program": "convert"', '"name": "imagemagick"', "普通 PDF 不优先走 ImageMagick / Ghostscript",
      "不随「整个存储」设置放宽", "用户正在看自己的页面时会报错转不了", "30 屏", "200 页", "150 秒", "offscreen",
      // 审查修正 5：CJKmainfont 默认值 FandolSong-Regular.otf（模板默认与显式覆盖都写清），并如实标注默认分支真机验证状态。
      "默认值", "CJKmainfont=FandolSong-Regular.otf", "FandolHei-Regular.otf", "FandolFang-Regular.otf", "默认分支未在真机用 xelatex 重编验证",
      // 审查修正 6：组合链与 Python / OCR / ImageMagick 工作区转递，不自动安装依赖、不主动劝装、不 pip install。
      "python_run", "python-run", "imagemagick convert", "ocr", "不自动安装", "不主动劝装", "pip install", "工作区模型转递", "latex-texmf",
      // P1-1 / P2 新同步事实：os.remove 已按 remove 写判钩住、pdftoppm 优先路由（且不在 zc-tool builtin）、systemTimezone 跟设备时区、HOME/TMPDIR 禁区排错、PANDOC_DEFAULT_DATA_DIR 非环境变量。
      "os.remove", "libc `remove()`", "pdftoppm", "zc-tool builtin pdftoppm", "systemTimezone: true", "HOME / TMPDIR 禁区", "PANDOC_DEFAULT_DATA_DIR", "不是环境变量名",
      // lint 提示：长文档目录是建议不是故障；中文字体默认样式已带。
      "TOC 域", "是建议、不是故障", "--toc",
      // 内存：512 MB 预留、3 GB 看门狗只在 cli_run；大文档高内存、避免并发重活。
      "512 MB", "3 GB", "1.29 GiB", "一次只跑一个大活", "每秒查一次",
      "zc-tool run", "run pandoc", "$ZCODE_NATIVE_DIR/libzctool.so", "cc pandoc", "127", "builtin", "转递", "不升版",
      "$TMPDIR", "Download", "设置 → CLI", "退出码", "126", "125",
    ]) {
      assert.ok(text.includes(needed), `cli-pandoc 缺少「${needed}」`);
    }
    // 没有档位、不编译、没有专属依赖子目录：这些别的工具的词不该出现在它那份里；临时口径（1024 MB 预留、215 MB）与审查发现的错误说法不许留。
    for (const stale of [
      "省着用", "大活优先", "两档", "待填", "passthrough", "depsSubdir", "cli_install", "/Users/", "没有项目依赖目录", "215 MB", "1024 MB", "45%",
      "拥有和 Pandoc 一样的窄权限", "它跑在 Pandoc 自带的 Lua 5.4 里、不起子进程", 'mode="outline" 看页数、读回文字层',
      "用户自己的模板 / 默认参数文件放工具自己的家", "Pandoc 的用户模板在它自己的家里",
      // 错误的 shell 存在性与子进程可用 / 权限等价断言一律禁止回归。
      "这台手机上有", "有 `/bin/sh`，是安卓 bionic shell", "`os.execute` / `io.popen` 走 `/bin/sh`",
      "bionic 子进程拿的是更宽的整机护栏", "bionic 子进程拿的是整机护栏，不是 Pandoc 的窄权限", "Lua filter 的真实权限：进程内窄权限 + 子进程整机护栏",
      "os.execute 可用", "io.popen 可用", "pandoc.pipe 可用", "--filter 可用",
      "`os.execute` 可用", "`io.popen` 可用", "`pandoc.pipe` 可用", "`--filter` 可用",
      "子进程继承 Pandoc 的窄权限", "和 Pandoc 相同的窄权限",
      // 无 xlsx writer、无固定四根误套 read_document/lint、不教裸 magick、不把模型禁用规则写成代码硬阻断。
      "Pandoc 出的 docx / pptx / xlsx", "Pandoc 出 xlsx", "相对路径按工作区解析，和 `read_document` 一样",
      "代码已硬阻断", "全部由代码阻断", "它们不认 `$TMPDIR`、工具家、App 主目录（相对路径",
    ]) {
      assert.ok(!text.includes(stale), `cli-pandoc 里不该出现：「${stale}」`);
    }
    assert.ok(!/(?<!image)magick\b/i.test(text), "cli-pandoc 里不该教裸 magick 命令");
    assert.ok(!/"name"\s*:\s*"pandoc"[^\n]*\.xlsx/.test(text), "cli-pandoc 的 pandoc 调用示例不得输出 xlsx");
    assert.ok(!/(?<!不)继承 Pandoc 的(?:glibc )?窄权限/.test(text), "cli-pandoc 不能断言子进程继承 Pandoc 的窄权限");
    for (const line of text.split("\n")) {
      if (line.includes("os.execute") || line.includes("io.popen") || line.includes("pandoc.pipe") || line.includes("--filter")) {
        assert.ok(line.includes("禁用") || line.includes("禁止") || line.includes("不用"), `提到 Pandoc 子进程接口的行必须写明禁用/禁止：${line}`);
      }
    }
    // 内置通用 cli 技能与 documents 技能同步检查：不再把 Pandoc 用户模板指向工具家；写清 outline 对 PDF 只报页数不抽正文；45% 全局预算未被改成 52%。
    const cliSkill = readFileSync(join(cliSkillsRoot, "..", "..", "skills", "cli", "SKILL.md"), "utf8");
    assert.ok(!cliSkill.includes("Pandoc 的用户模板在它自己的家里"), "cli 技能里还写着 Pandoc 用户模板放工具家");
    assert.ok(cliSkill.includes("Pandoc 的用户模板 / 参数文件放当前工作区"), "cli 技能里没写 Pandoc 用户模板放工作区");
    assert.ok(cliSkill.includes("Pandoc 的") && cliSkill.includes("`os.execute`"), "cli 技能窄权限红线里没提 Pandoc Lua 子进程接口");
    for (const needed of [
      "Pandoc 的外部子进程接口则全部禁用", "`os.execute` / `io.popen` / `pandoc.pipe` 和外部 `--filter`",
      "行为不保证、可能直接失败", "不继承 Pandoc 的 glibc 窄权限", "模型使用规则", "代码没有硬阻断", "顶层护栏范围", "其他 App 项目",
      "安全边界", "工作区模型转递", "--lua-filter",
    ]) {
      assert.ok(cliSkill.includes(needed), `cli 技能缺少 Pandoc 子进程禁用边界「${needed}」`);
    }
    for (const stale of ["这台手机上有", "`os.execute` / `io.popen` / `pandoc.pipe` 拉起的 `/bin/sh`", "Pandoc 的 Lua `os.execute` / `io.popen` / `pandoc.pipe` 拉起的"]) {
      assert.ok(!cliSkill.includes(stale), `cli 技能里不该再有 Pandoc 子进程旧说法：「${stale}」`);
    }
    assert.ok(cliSkill.includes("45% 后台内存预算"), "cli 技能的全局后台预算应保持 45%（未接入 memory52）");
    assert.ok(!cliSkill.includes("52%"), "cli 技能里不该混入 52% 全局预算");
    const docSkill = readFileSync(join(cliSkillsRoot, "..", "..", "skills", "documents", "SKILL.md"), "utf8");
    assert.ok(docSkill.includes("PDF **只报页数、一行文字都不抽**"), "documents 技能里没写清 PDF outline 不抽文字");
    for (const needed of ["没有固定四根限制", "file-guard", "秘密/受保护目录规则", "固定四个可读根", "只属于 `document_screenshot` / `document_pdf`"]) {
      assert.ok(docSkill.includes(needed), `documents 技能缺少读路径范围说明「${needed}」`);
    }
    for (const line of docSkill.split("\n")) {
      if (line.includes("read_document") || line.includes("_lint")) {
        assert.ok(!line.includes("不认 `$TMPDIR`") && !line.includes("不认 $TMPDIR"), `documents 技能不能把 read_document/lint 写成不认 $TMPDIR：${line}`);
      }
    }
    assert.ok(!docSkill.includes("52%"), "documents 技能里不该混入 52% 全局预算");
    assert.ok(!/(?<!ZCODE_)P26|Redmi|HyperOS/i.test(text), "cli-pandoc 里不该出现设备型号词");
  });

  test("Pandoc 反向路由：cli-latex / cli-ocr / cli-python 各有真实工作区文件交接链，分步调用、不建自动桥、禁用 Pandoc 子进程接口", () => {
    const readSkill = (name) => readFileSync(join(cliSkillsRoot, name, "SKILL.md"), "utf8");
    const sectionFrom = (name, heading) => {
      const text = readSkill(name);
      const start = text.indexOf(heading);
      assert.ok(start >= 0, `${name} 缺少 Pandoc 反向路由小节标题「${heading}」`);
      const end = text.indexOf("\n---", start + heading.length);
      return end < 0 ? text.slice(start) : text.slice(start, end);
    };
    const assertInOrder = (section, needles, label) => {
      let cursor = -1;
      for (const needle of needles) {
        const at = section.indexOf(needle, cursor + 1);
        assert.ok(at > cursor, `${label} 缺少按顺序出现的环节「${needle}」`);
        cursor = at;
      }
    };

    const latex = sectionFrom("cli-latex", "### 反向接入 Pandoc：`.tex` → `latex build`");
    assertInOrder(latex, ['"name":"pandoc"', "--template=zcode", "CJKmainfont=FandolSong-Regular.otf", ".tex", '"name":"latex"', '"build"', ".pdf"], "cli-latex Pandoc→LaTeX 链");
    for (const needed of ["latex build", "cli-pandoc", "当前工作区", "read_document", "文字可选", "--pdf-engine", "Python（外置）", "$TMPDIR", "Download", "没有自动桥", "全部禁用", "不自动安装", "不主动劝装"]) {
      assert.ok(latex.includes(needed), `cli-latex Pandoc 交接段缺少「${needed}」`);
    }

    const ocr = sectionFrom("cli-ocr", "### OCR 接 Pandoc：`pdftoppm` → `ocr` → Pandoc");
    assertInOrder(ocr, ["pdftoppm", ".zcode/artifacts/handoff/scan", '"name":"ocr"', "--output", ".txt", "ocr.md", '"name":"pandoc"', ".docx"], "pdftoppm→OCR→Pandoc 链");
    for (const needed of ["cli-pandoc", "当前工作区", "自己的 shell", "不在 `zc-tool builtin`", "ocr-site", "-f markdown", "没有自动桥", "$TMPDIR", "Download", "全部禁用", "不自动安装", "不主动劝装"]) {
      assert.ok(ocr.includes(needed), `cli-ocr Pandoc 交接段缺少「${needed}」`);
    }

    const python = sectionFrom("cli-python", "### 与 Pandoc 的工作区文件交接");
    const reverseAt = python.indexOf("- **反向 `gfm` → Python 后处理**");
    assert.ok(reverseAt > 0, "cli-python Pandoc 交接段缺少反向 gfm 子链");
    const pythonForward = python.slice(0, reverseAt);
    const pythonReverse = python.slice(reverseAt);
    assertInOrder(pythonForward, ['"name":"python"', "clean.py", "summary.md", '"name":"pandoc"', "summary.docx"], "Python 清洗→Pandoc 链");
    assertInOrder(pythonReverse, ['"name":"pandoc"', '"输入.docx"', '"-t"', '"gfm"', "from-docx.md", '"name":"python"', "post.py"], "Pandoc 反向 gfm→Python 链");
    for (const needed of ["cli-pandoc", "python-run", "当前工作区", "py-ext", "pip install", "不自动安装", "不主动劝装", "$TMPDIR", "Download", "没有自动桥", "--filter", "os.execute", "全部禁用"]) {
      assert.ok(python.includes(needed), `cli-python Pandoc 交接段缺少「${needed}」`);
    }

    // 三段都只写已有命令链，不把自动桥、外部 --filter 或 --pdf-engine 当可执行参数塞进示例。
    for (const [label, section] of [["cli-latex", latex], ["cli-ocr", ocr], ["cli-python", python]]) {
      assert.ok(!section.includes('"--filter"'), `${label} 不得在示例参数里使用外部 --filter`);
      assert.ok(!section.includes('"--pdf-engine') && !section.includes("--pdf-engine="), `${label} 不得在示例参数里使用 --pdf-engine`);
      assert.ok(!/\$TMPDIR\/.*\.(?:md|tex|png|docx|pdf)/.test(section), `${label} 不得用 $TMPDIR 路径交接文件`);
    }

    // 正向 cli-pandoc 也保留指向这三份技能的入口，路由双向可查。
    const pandoc = readSkill("cli-pandoc");
    for (const needle of ["cli-latex", "cli-ocr", "cli-python", "pdftoppm", "latex build", "-t gfm"]) {
      assert.ok(pandoc.includes(needle), `cli-pandoc 缺少对应路由「${needle}」`);
    }
  });

  test("十七份随行技能每份都写了 zc-tool run / cc / builtin+转递 三样，统一实际 PATH 与边界，且版本钉死不升版", () => {
    for (const name of EXPECTED_SKILLS) {
      const text = readFileSync(join(cliSkillsRoot, name, "SKILL.md"), "utf8");
      assert.ok(text.includes("zc-tool run"), `${name} 缺少经 zc-tool run 的脚本 / 构建写法`);
      assert.ok(text.includes("$ZCODE_NATIVE_DIR/libzctool.so"), `${name} 缺少统一入口的变量写法`);
      assert.ok(text.includes(`cc ${name.replace(/^cli-/, "")}`), `${name} 缺少本工具的 cc 说明`);
      assert.ok(text.includes("builtin"), `${name} 缺少 builtin 白名单说明`);
      assert.ok(text.includes("转递"), `${name} 缺少模型转递说明`);
      assert.ok(/钉死|不升版/.test(text), `${name} 缺少版本钉死说明`);
      assert.ok(text.includes("<App>/files/bin:/system/bin:/system/xbin"), `${name} 缺少实际 PATH=<App>/files/bin:/system/bin:/system/xbin 说明`);
      assert.ok(text.includes("PATH 可见不等于跨 bionic/glibc 或权限都能直接调"), `${name} 缺少 PATH 可见不等于能直接调的边界说明`);
      for (const stale of ["PATH 没有 `files/bin`", "PATH 里没有 `git`", "只有系统 PATH", "PATH 只有 `/system/bin:/system/xbin`", "cli_run` 起的进程里 PATH 没有"]) {
        assert.ok(!text.includes(stale), `${name} 里还有错误 PATH 说法：「${stale}」`);
      }
    }
  });

  // ── 2. syncToolSkill / removeToolSkill 行为 ────────────────────────────────

  test("syncToolSkill：整棵目录镜像同步、与源一字不差、源里没有的旧文件会被清掉", () => {
    const fakeEngine = makeFakeEngine("sync-mirror");
    const { home } = makeFakeAppAndHome("sync-mirror");
    const logs = [];

    assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-python", log: (m) => logs.push(m) }), true);

    const srcDir = join(fakeEngine, "cli", "skills", "cli-python");
    const dstDir = join(home, ".zcode", "skills", "cli-python");
    assert.deepEqual(walkFiles(dstDir), walkFiles(srcDir));
    for (const rel of walkFiles(srcDir)) {
      assert.equal(readFileSync(join(dstDir, rel), "utf8"), readFileSync(join(srcDir, rel), "utf8"));
    }

    // 目标里塞入源里没有的旧文件、旧子目录，并篡改 SKILL.md
    writeFileSync(join(dstDir, "stale.md"), "old");
    mkdirSync(join(dstDir, "obsolete"), { recursive: true });
    writeFileSync(join(dstDir, "obsolete", "gone.md"), "gone");
    writeFileSync(join(dstDir, "SKILL.md"), "corrupted");

    assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-python", log: (m) => logs.push(m) }), true);
    assert.equal(existsSync(join(dstDir, "stale.md")), false, "源里没有的旧文件应被清掉");
    assert.equal(existsSync(join(dstDir, "obsolete")), false, "源里没有的旧子目录应被清掉");
    assert.equal(readFileSync(join(dstDir, "SKILL.md"), "utf8"), readFileSync(join(srcDir, "SKILL.md"), "utf8"));
  });

  test("syncToolSkill：源目录缺失时不崩、只记日志并返回 false", () => {
    const fakeEngine = makeFakeEngine("missing-src", []);
    const { home } = makeFakeAppAndHome("missing-src");
    const logs = [];

    const ok = syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-python", log: (m) => logs.push(m) });
    assert.equal(ok, false);
    assert.ok(logs.length > 0, "源目录缺失时应当记日志");
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-python")), false);
  });

  test("removeToolSkill：删目录并清 config.json 的 skillOverrides / skills / skill 残留，保留其他项", () => {
    const fakeEngine = makeFakeEngine("remove-overrides");
    const { home } = makeFakeAppAndHome("remove-overrides");
    syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-python" });

    const pySkillMd = join(home, ".zcode", "skills", "cli-python", "SKILL.md");
    const otherSkillMd = join(home, ".zcode", "skills", "my-custom", "SKILL.md");
    writeConfig(home, {
      mcp: { servers: { demo: { type: "http", url: "http://127.0.0.1:1/mcp" } } },
      skillOverrides: {
        [pySkillMd]: { enable: false },
        [otherSkillMd]: { enable: false },
      },
      skills: {
        enabled: true,
        roots: ["/tmp/extra"],
        [pySkillMd]: { enable: false },
      },
      skill: {
        [pySkillMd]: { enable: false },
      },
    });

    assert.equal(removeToolSkill({ home, skill: "cli-python" }), true);
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-python")), false);

    const after = readConfig(home);
    assert.deepEqual(after.skillOverrides, { [otherSkillMd]: { enable: false } }, "只清目标技能，保留其他覆盖");
    assert.deepEqual(after.skills, { enabled: true, roots: ["/tmp/extra"] }, "清 skills 下的路径条目，保留 runtime 字段");
    assert.equal("skill" in after, false, "清完最后一条后空段应移除");
    assert.deepEqual(after.mcp, { servers: { demo: { type: "http", url: "http://127.0.0.1:1/mcp" } } }, "其他配置不受影响");
  });

  test("removeToolSkill & syncToolSkill：不是目录的东西（普通文件、软链）一律不动", () => {
    const fakeEngine = makeFakeEngine("non-dir");
    const { home } = makeFakeAppAndHome("non-dir");
    const skillsDir = join(home, ".zcode", "skills");
    mkdirSync(skillsDir, { recursive: true });

    // 普通文件
    const regularFile = join(skillsDir, "cli-libtv");
    writeFileSync(regularFile, "not a directory");
    // 软链指向外部目录
    const outsideDir = join(root, "non-dir", "outside-precious");
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, "keep.txt"), "precious");
    const symlinkPath = join(skillsDir, "cli-ffmpeg");
    symlinkSync(outsideDir, symlinkPath);

    const logs = [];
    assert.equal(removeToolSkill({ home, skill: "cli-libtv", log: (m) => logs.push(m) }), false);
    assert.equal(removeToolSkill({ home, skill: "cli-ffmpeg", log: (m) => logs.push(m) }), false);
    assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-libtv", log: (m) => logs.push(m) }), false);
    assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-ffmpeg", log: (m) => logs.push(m) }), false);

    assert.equal(readFileSync(regularFile, "utf8"), "not a directory", "普通文件不能被删或改");
    assert.equal(lstatSync(symlinkPath).isSymbolicLink(), true, "软链本身不能被删");
    assert.equal(readFileSync(join(outsideDir, "keep.txt"), "utf8"), "precious", "软链指向的外部目录不能被动");
    assert.equal(safeRemoveDirectory(symlinkPath), false, "safeRemoveDirectory 默认不删软链");
    assert.equal(safeRemoveDirectory(regularFile), false, "safeRemoveDirectory 不删普通文件");
  });

  test("removeToolSkill：config.json 损坏或不存在时不崩、不改坏文件", () => {
    const { home } = makeFakeAppAndHome("broken-cfg");
    const cfgFile = writeConfig(home, "{ broken json");
    const logs = [];
    assert.equal(removeToolSkill({ home, skill: "cli-python", log: (m) => logs.push(m) }), false);
    assert.equal(readFileSync(cfgFile, "utf8"), "{ broken json", "坏配置文件一字节都不能改");
    assert.ok(logs.length > 0);

    const { home: emptyHome } = makeFakeAppAndHome("missing-cfg");
    assert.equal(removeToolSkill({ home: emptyHome, skill: "cli-python" }), false);
    assert.equal(existsSync(join(emptyHome, ".zcode", "cli", "config.json")), false, "不存在时不该新建 config.json");
  });

  // ── 3. syncCliToolSkills 启动对账 ─────────────────────────────────────────

  test("syncCliToolSkills：装且开→同步；关→删并清残留；重新开→同步回来；坏记录/未装→清残留", () => {
    const fakeEngine = makeFakeEngine("reconcile-cycle");
    const { appDir, home } = makeFakeAppAndHome("reconcile-cycle");

    // 用户自己的技能不能被碰
    const userSkillDir = join(home, ".zcode", "skills", "my-own-skill");
    mkdirSync(userSkillDir, { recursive: true });
    writeFileSync(join(userSkillDir, "SKILL.md"), "user own");

    // 1) python 装且开；ffmpeg 没装但磁盘和 config.json 有残留；libtv 是坏记录（入口文件缺失）且有残留
    installFakeTool(appDir, {
      name: "python",
      executable: "bin/python3.13",
      record: {
        name: "python",
        version: "3.13.18",
        kind: "glibc",
        installedAt: "2026-12-14T00:00:00.000Z",
        executable: "bin/python3.13",
        enabled: true,
        mode: "necessary",
        skill: "cli-python",
      },
    });
    installFakeTool(appDir, {
      name: "libtv",
      executable: "bin/libtv",
      withExecutable: false, // 坏记录：程序文件不见了
      record: {
        name: "libtv",
        version: "1.2.0",
        kind: "glibc",
        installedAt: "2026-12-14T00:00:00.000Z",
        executable: "bin/libtv",
        enabled: true,
        skill: "cli-libtv",
      },
    });
    // 给 ffmpeg 和 libtv 制造残留目录和 skillOverrides
    for (const stale of ["cli-ffmpeg", "cli-libtv"]) {
      const d = join(home, ".zcode", "skills", stale);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "SKILL.md"), "stale");
    }
    const ffmpegSkillMd = join(home, ".zcode", "skills", "cli-ffmpeg", "SKILL.md");
    const libtvSkillMd = join(home, ".zcode", "skills", "cli-libtv", "SKILL.md");
    const pySkillMd = join(home, ".zcode", "skills", "cli-python", "SKILL.md");
    writeConfig(home, {
      skillOverrides: {
        [ffmpegSkillMd]: { enable: false },
        [libtvSkillMd]: { enable: false },
      },
    });

    const first = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
    assert.deepEqual(first.synced, ["cli-python"]);
    assert.deepEqual(first.removed.slice().sort(), ["cli-ffmpeg", "cli-libtv"]);
    assert.equal(existsSync(pySkillMd), true);
    assert.equal(
      readFileSync(pySkillMd, "utf8"),
      readFileSync(join(fakeEngine, "cli", "skills", "cli-python", "SKILL.md"), "utf8"),
    );
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-ffmpeg")), false);
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-libtv")), false);
    assert.equal(existsSync(join(userSkillDir, "SKILL.md")), true, "用户自己的技能不能被动");
    assert.equal("skillOverrides" in readConfig(home), false, "未装和坏记录的残留 skillOverrides 都要清掉");

    // 2) 把 python 开关拨关，并模拟用户之前在技能页关过它（写 skillOverrides 残留）
    writeConfig(home, { skillOverrides: { [pySkillMd]: { enable: false } } });
    installFakeTool(appDir, {
      name: "python",
      executable: "bin/python3.13",
      record: {
        name: "python",
        version: "3.13.18",
        kind: "glibc",
        installedAt: "2026-12-14T00:00:00.000Z",
        executable: "bin/python3.13",
        enabled: false,
        mode: "necessary",
        skill: "cli-python",
      },
    });

    const second = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
    assert.deepEqual(second.synced, []);
    assert.deepEqual(second.removed, ["cli-python"]);
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-python")), false, "开关关着时应删掉随行技能");
    assert.equal("skillOverrides" in readConfig(home), false, "开关关着时应清掉 skillOverrides 残留");

    // 3) 重新打开 python 开关 → 技能同步回来，且和源一字不差
    installFakeTool(appDir, {
      name: "python",
      executable: "bin/python3.13",
      record: {
        name: "python",
        version: "3.13.18",
        kind: "glibc",
        installedAt: "2026-12-14T00:00:00.000Z",
        executable: "bin/python3.13",
        enabled: true,
        mode: "heavy",
        skill: "cli-python",
      },
    });

    const third = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
    assert.deepEqual(third.synced, ["cli-python"]);
    assert.equal(existsSync(pySkillMd), true);
    assert.equal(
      readFileSync(join(home, ".zcode", "skills", "cli-python", "references", "errors-and-packages.md"), "utf8"),
      readFileSync(join(fakeEngine, "cli", "skills", "cli-python", "references", "errors-and-packages.md"), "utf8"),
    );
  });

  test("syncCliToolSkills：老用户 1.6.6 libtv 缺 enabled / skill 字段→按开着同步 cli-libtv，不动程序、家目录和注册表", () => {
    const fakeEngine = makeFakeEngine("legacy-libtv");
    const { appDir, home } = makeFakeAppAndHome("legacy-libtv");

    // 构造 1.6.6 老用户状态：registry.json 无 enabled / mode / skill 字段；cli-home 有凭据
    const legacyRecord = {
      name: "libtv",
      version: "1.2.0",
      kind: "glibc",
      installedAt: "2026-12-13T08:00:00.000Z",
      executable: "bin/libtv",
    };
    installFakeTool(appDir, { name: "libtv", executable: "bin/libtv", record: legacyRecord });
    const regFile = join(appDir, "files", "cli", "registry.json");
    const regBefore = readFileSync(regFile, "utf8");
    const exeFile = join(appDir, "files", "cli", "libtv", "bin", "libtv");
    const exeBefore = readFileSync(exeFile, "utf8");
    const credFile = join(appDir, "files", "cli-home", "libtv", ".libtv", "credentials.json");
    mkdirSync(dirname(credFile), { recursive: true });
    writeFileSync(credFile, '{"token":"keep-me"}');

    const outcome = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
    assert.deepEqual(outcome.synced, ["cli-libtv"]);
    assert.equal(
      readFileSync(join(home, ".zcode", "skills", "cli-libtv", "SKILL.md"), "utf8"),
      readFileSync(join(fakeEngine, "cli", "skills", "cli-libtv", "SKILL.md"), "utf8"),
    );
    assert.equal(readFileSync(regFile, "utf8"), regBefore, "对账绝不能改写老用户的 registry.json");
    assert.equal(readFileSync(exeFile, "utf8"), exeBefore, "对账绝不能动程序文件");
    assert.equal(readFileSync(credFile, "utf8"), '{"token":"keep-me"}', "对账绝不能动工具家目录和登录凭据");
  });

  test("syncCliToolSkills：某个技能源目录缺失时不崩、只记日志，其余工具正常对账", () => {
    const fakeEngine = makeFakeEngine("partial-src", ["cli-libtv"]); // 故意缺少 cli-python 源目录
    const { appDir, home } = makeFakeAppAndHome("partial-src");
    installFakeTool(appDir, {
      name: "libtv",
      executable: "bin/libtv",
      record: { name: "libtv", version: "1.2.0", kind: "glibc", executable: "bin/libtv", enabled: true },
    });
    installFakeTool(appDir, {
      name: "python",
      executable: "bin/python3.13",
      record: { name: "python", version: "3.13.18", kind: "glibc", executable: "bin/python3.13", enabled: true },
    });

    const logs = [];
    const outcome = syncCliToolSkills({ appDir, engineDir: fakeEngine, home, log: (m) => logs.push(m) });
    assert.deepEqual(outcome.synced, ["cli-libtv"], "源存在的那一份应当正常同步");
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-libtv", "SKILL.md")), true);
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-python")), false);
    assert.ok(logs.some((line) => line.includes("cli-python")), "缺源的技能应当记日志");
  });

  test("syncCliToolSkills & removeToolSkill：.disabled 标记文件拦截 + 软链别名 home 路径的 config.json 清理", () => {
    const fakeEngine = makeFakeEngine("disabled-and-alias");
    const { appDir, home } = makeFakeAppAndHome("disabled-and-alias");
    installFakeTool(appDir, {
      name: "ffmpeg",
      executable: "bin/ffmpeg",
      record: { name: "ffmpeg", version: "n9.1-7-gb19b76de55", kind: "glibc", executable: "bin/ffmpeg", enabled: true },
    });
    // 先正常同步
    assert.deepEqual(syncCliToolSkills({ appDir, engineDir: fakeEngine, home }).synced, ["cli-ffmpeg"]);
    // 构造一个指向 home 的软链别名（模拟安卓 /data/data/<pkg>/files/home -> /data/user/0/<pkg>/files/home）
    const homeAlias = join(root, "disabled-and-alias", "home-alias");
    symlinkSync(home, homeAlias);
    const aliasSkillMd = join(homeAlias, ".zcode", "skills", "cli-ffmpeg", "SKILL.md");
    const wsSkillMd = join(home, ".zcode", "workspace", "default", ".zcode", "skills", "cli-ffmpeg", "SKILL.md");
    writeConfig(home, {
      skills: {
        [aliasSkillMd]: { enable: false },
        [wsSkillMd]: { enable: false },
      },
    });
    // 放上 .disabled/ffmpeg 停用标记文件
    mkdirSync(join(appDir, "files", "cli", ".disabled"), { recursive: true });
    writeFileSync(join(appDir, "files", "cli", ".disabled", "ffmpeg"), "");

    const outcome = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
    assert.deepEqual(outcome.synced, []);
    assert.deepEqual(outcome.removed, ["cli-ffmpeg"]);
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-ffmpeg")), false);
    // 软链别名条目应被清理，但工作区同名技能条目必须保留
    assert.deepEqual(readConfig(home).skills, { [wsSkillMd]: { enable: false } });
  });

  // ── 4. cli-pandoc owner 标记与同名用户数据保护（M1）────────────────────────

  test("cli-pandoc：源 owner 标记为普通文件、内容精确，且列入 check-apk-engine.py 的 ENGINE_FILES", () => {
    const markerPath = join(cliSkillsRoot, "cli-pandoc", ".zcode-builtin-owner");
    assert.equal(lstatSync(markerPath).isFile(), true, "源标记本身必须是普通文件");
    assert.equal(readFileSync(markerPath, "utf8"), PANDOC_OWNER_CONTENT);
    assert.equal(
      readFileSync(join(engineDir, "skills", "yq", ".zcode-builtin-owner"), "utf8"),
      "managed-by: 涂鸦zcode\nskill: yq\nsince: 1.7.6\n",
      "参考的 yq 标记格式",
    );

    const checker = readFileSync(join(__dirname, "check-apk-engine.py"), "utf8");
    const block = checker.match(/ENGINE_FILES = \[([\s\S]*?)\n\]/);
    assert.ok(block, "check-apk-engine.py 里找不到 ENGINE_FILES 列表");
    assert.ok(block[1].includes('"cli/skills/cli-pandoc/.zcode-builtin-owner"'), "ENGINE_FILES 必须包含 cli-pandoc owner 标记");
    assert.ok(block[1].includes('"cli/skills/cli-pandoc/SKILL.md"'), "ENGINE_FILES 仍要包含 cli-pandoc SKILL.md");
  });

  test("cli-pandoc 未装 / enabled=false / .disabled / 坏记录启动对账：用户目录、references 和 config 全部保留", () => {
    const fakeEngine = makeFakeEngine("pandoc-m1-reconcile-engine", ["cli-pandoc"]);
    // 即使临时引擎里没放 cli-pandoc 源目录，启动对账也不能误删用户同名目录
    const minimalEngine = makeFakeEngine("pandoc-m1-reconcile-minimal-engine", []);
    const modes = ["not-installed", "enabled-false", "disabled-file", "broken-record"];

    for (const mode of modes) {
      for (const [tag, engine] of [["full", fakeEngine], ["minimal", minimalEngine]]) {
        const { appDir, home } = makeFakeAppAndHome(`pandoc-m1-reconcile-${mode}-${tag}`);
        const userDir = seedUserPandocDir(home);
        const paths = seedPandocOverrides(home);
        const cfgBefore = readFileSync(paths.configFile, "utf8");

        if (mode !== "not-installed") {
          installFakePandoc(appDir, { enabled: mode !== "enabled-false", withExecutable: mode !== "broken-record" });
        }
        if (mode === "disabled-file") {
          mkdirSync(join(appDir, "files", "cli", ".disabled"), { recursive: true });
          writeFileSync(join(appDir, "files", "cli", ".disabled", "pandoc"), "");
        }

        const outcome = syncCliToolSkills({ appDir, engineDir: engine, home });
        assert.deepEqual(outcome, { synced: [], removed: [] }, `${mode}/${tag}：用户同名目录不能进 removed`);
        assertUserPandocFiles(userDir);
        assert.equal(existsSync(join(userDir, ".zcode-builtin-owner")), false, "用户目录没有被塞进 App 标记");
        assert.equal(readFileSync(paths.configFile, "utf8"), cfgBefore, `${mode}/${tag}：config.json 一个字节都不能改`);

        // server.mjs 直调 removeToolSkill 时只给 home/skill（不给 engineDir），同样不能删用户目录或清配置
        assert.equal(removeToolSkill({ home, skill: "cli-pandoc" }), false);
        assertUserPandocFiles(userDir);
        assert.equal(readFileSync(paths.configFile, "utf8"), cfgBefore);
      }
    }

    // 同一次对账里：老工具未带标记的残留照旧删并清覆盖，cli-pandoc 用户目录和配置不动
    const legacyEngine = makeFakeEngine("pandoc-m1-legacy-compare-engine", ["cli-pandoc", "cli-python"]);
    const { appDir, home } = makeFakeAppAndHome("pandoc-m1-legacy-compare");
    const pandocDir = seedUserPandocDir(home);
    const pyDir = join(home, ".zcode", "skills", "cli-python");
    mkdirSync(pyDir, { recursive: true });
    writeFileSync(join(pyDir, "SKILL.md"), "old python leftover");
    const pandocMd = join(pandocDir, "SKILL.md");
    const pyMd = join(pyDir, "SKILL.md");
    writeConfig(home, { skillOverrides: { [pandocMd]: { enable: false }, [pyMd]: { enable: false } } });

    const compared = syncCliToolSkills({ appDir, engineDir: legacyEngine, home });
    assert.deepEqual(compared, { synced: [], removed: ["cli-python"] });
    assertUserPandocFiles(pandocDir);
    assert.equal(existsSync(pyDir), false, "无标记老工具残留目录仍按原规则删除");
    assert.deepEqual(readConfig(home).skillOverrides, { [pandocMd]: { enable: false } }, "老工具残留配置照清，cli-pandoc 配置保留");
  });

  test("cli-pandoc 首次安装碰撞：备份在技能扫描根外（skill-backups/-user/-user-2）不撞名，用户覆盖迁到备份路径、App 不被误禁，二次同步幂等", () => {
    const fakeEngine = makeFakeEngine("pandoc-m1-collision-engine", ["cli-pandoc"]);

    // A：备份根已有 cli-pandoc-user → 本次备份到备份根 cli-pandoc-user-2；扫描根 ~/.zcode/skills 里绝不出现备份目录。
    {
      const { appDir, home } = makeFakeAppAndHome("pandoc-m1-collision-a");
      installFakePandoc(appDir);
      const skillsDir = join(home, ".zcode", "skills");
      const backupRoot = skillBackupsRoot(home);
      seedUserPandocDir(home);
      const firstBackup = join(backupRoot, "cli-pandoc-user");
      mkdirSync(join(firstBackup, "references"), { recursive: true });
      writeFileSync(join(firstBackup, "SKILL.md"), "---\nname: cli-pandoc\n---\n更早保留的用户技能\n");
      writeFileSync(join(firstBackup, "references", "old.md"), "上一次的内容");
      const cfg = seedPandocOverrides(home);
      writeConfig(home, {
        mcp: { servers: { keep: { type: "http", url: "http://127.0.0.1:9/mcp" } } },
        skillOverrides: { [cfg.appSkillMd]: { enable: false }, [cfg.otherSkillMd]: { enable: false } },
        skills: { enabled: true, roots: ["/keep/roots"], [cfg.appSkillMd]: { enable: false } },
        skill: { [cfg.appSkillMd]: { enable: false }, [cfg.otherSkillMd]: { enable: false } },
      });

      const first = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
      assert.deepEqual(first, { synced: ["cli-pandoc"], removed: [] });
      const secondBackup = join(backupRoot, "cli-pandoc-user-2");
      assertUserPandocFiles(secondBackup);
      assert.equal(readFileSync(join(firstBackup, "references", "old.md"), "utf8"), "上一次的内容");
      assertAppPandocDir(fakeEngine, home);
      const target = join(skillsDir, "cli-pandoc");
      assert.equal(existsSync(join(target, "references")), false, "App 目录是新同步出来的，不混用户 references");

      // 扫描根里只有一个 frontmatter name = cli-pandoc 的技能（App 的），没有任何 -user 备份混进来。
      assert.deepEqual(readdirSync(skillsDir).sort(), ["cli-pandoc"]);
      assert.deepEqual(scanSkillEntries(skillsDir).filter((s) => s.name === "cli-pandoc").map((s) => s.dir), [target]);
      assert.equal(secondBackup.startsWith(`${skillsDir}/`), false, "备份必须在技能扫描根之外");

      // 用户的 enable:false 覆盖原值迁到 secondBackup 的 SKILL.md；App 路径 appSkillMd 在三段里都不留禁用键。
      const expectedSecondMd = join(secondBackup, "SKILL.md");
      let conf = readConfig(home);
      assert.deepEqual(conf.skillOverrides, { [expectedSecondMd]: { enable: false }, [cfg.otherSkillMd]: { enable: false } });
      assert.deepEqual(conf.skills, { enabled: true, roots: ["/keep/roots"], [expectedSecondMd]: { enable: false } });
      assert.deepEqual(conf.skill, { [expectedSecondMd]: { enable: false }, [cfg.otherSkillMd]: { enable: false } });
      const cfgAfterFirst = readFileSync(cfg.configFile, "utf8");

      // 第二次同步：App 目录被改坏 / 塞进多余文件会被还原和 prune，但不新增备份、不动备份、不改 config 一个字节。
      writeFileSync(join(target, "SKILL.md"), "tampered app copy");
      writeFileSync(join(target, "stale.txt"), "stale");
      const backupListingBefore = readdirSync(backupRoot).sort();
      const second = syncCliToolSkills({ appDir, engineDir: fakeEngine, home });
      assert.deepEqual(second, { synced: ["cli-pandoc"], removed: [] });
      assertAppPandocDir(fakeEngine, home);
      assert.equal(existsSync(join(target, "stale.txt")), false);
      assert.deepEqual(readdirSync(backupRoot).sort(), backupListingBefore, "第二次同步不能再新增 -user 备份");
      assert.deepEqual(readdirSync(skillsDir).sort(), ["cli-pandoc"], "第二次同步不能往技能扫描根写备份");
      assert.equal(readFileSync(cfg.configFile, "utf8"), cfgAfterFirst, "第二次同步幂等，不重写 config.json");
    }

    // B：备份根 -user 是普通文件、-user-2 是悬空软链（都占名字）→ 本次改名到备份根 -user-3，原占位不被覆盖；扫描根仍只有 App 目录。
    {
      const { home } = makeFakeAppAndHome("pandoc-m1-collision-b");
      seedUserPandocDir(home);
      const skillsDir = join(home, ".zcode", "skills");
      const backupRoot = skillBackupsRoot(home);
      mkdirSync(backupRoot, { recursive: true });
      writeFileSync(join(backupRoot, "cli-pandoc-user"), "file at -user");
      const dangling = join(backupRoot, "cli-pandoc-user-2");
      const danglingTarget = join(home, "missing-symlink-target");
      symlinkSync(danglingTarget, dangling);

      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);
      assertUserPandocFiles(join(backupRoot, "cli-pandoc-user-3"));
      assert.equal(readFileSync(join(backupRoot, "cli-pandoc-user"), "utf8"), "file at -user");
      assert.equal(lstatSync(dangling).isSymbolicLink(), true);
      assert.equal(readlinkSync(dangling), danglingTarget);
      assertAppPandocDir(fakeEngine, home);
      assert.deepEqual(readdirSync(skillsDir), ["cli-pandoc"], "普通占位和悬空软链也绝不放技能扫描根");
    }
  });

  test("cli-pandoc 普通文件 / 软链 / 悬空软链 / 假标记 / 软链标记 / 差一字节标记：同步原样改名，删除一律不动", () => {
    const fakeEngine = makeFakeEngine("pandoc-m1-kinds-engine", ["cli-pandoc"]);
    const sourceMarkerFile = join(pandocSourceDir(fakeEngine), ".zcode-builtin-owner");
    const kinds = ["file", "symlink", "broken-symlink", "fake-marker", "symlink-marker", "trailing-only-diff"];

    for (const kind of kinds) {
      const { home } = makeFakeAppAndHome(`pandoc-m1-kind-${kind}`);
      const skillsDir = join(home, ".zcode", "skills");
      mkdirSync(skillsDir, { recursive: true });
      const target = join(skillsDir, "cli-pandoc");
      const external = join(home, "external-precious");
      const externalMarkerContent = kind === "symlink" ? PANDOC_OWNER_CONTENT : "外部目录自己的标记\n";
      if (kind === "symlink" || kind === "broken-symlink") {
        mkdirSync(external, { recursive: true });
        writeFileSync(join(external, "keep.txt"), `precious-${kind}`);
        // 外部目录里故意放一个内容完全匹配的标记当诱饵：也绝不能顺着软链去认它、删它或写它
        writeFileSync(join(external, ".zcode-builtin-owner"), externalMarkerContent);
      }
      const externalFilesBefore = kind === "symlink" || kind === "broken-symlink" ? readdirSync(external).sort() : null;

      let expectedLink = null;
      if (kind === "file") {
        writeFileSync(target, "user plain file\n");
      } else if (kind === "symlink") {
        symlinkSync(external, target);
        expectedLink = external;
      } else if (kind === "broken-symlink") {
        expectedLink = join(home, "nonexistent-dir-for-broken-link");
        symlinkSync(expectedLink, target);
      } else {
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "SKILL.md"), `user SKILL.md for ${kind}\n`);
        const markerInTarget = join(target, ".zcode-builtin-owner");
        if (kind === "fake-marker") {
          writeFileSync(markerInTarget, "这不是 App 的所有权标记\n");
        } else if (kind === "trailing-only-diff") {
          writeFileSync(markerInTarget, PANDOC_OWNER_CONTENT.slice(0, -1)); // 只少末尾换行也不算一致
        } else if (kind === "symlink-marker") {
          symlinkSync(sourceMarkerFile, markerInTarget); // 指向真标记的软链也不算普通标记文件
        }
      }

      const assertOriginalTargetAt = (path) => {
        if (kind === "file") {
          assert.equal(lstatSync(path).isFile(), true);
          assert.equal(readFileSync(path, "utf8"), "user plain file\n");
        } else if (kind === "symlink" || kind === "broken-symlink") {
          assert.equal(lstatSync(path).isSymbolicLink(), true, `${kind} 的链接本身必须保留`);
          assert.equal(readlinkSync(path), expectedLink);
        } else {
          assert.equal(lstatSync(path).isDirectory(), true);
          assert.equal(readFileSync(join(path, "SKILL.md"), "utf8"), `user SKILL.md for ${kind}\n`);
          const markerInPath = join(path, ".zcode-builtin-owner");
          if (kind === "symlink-marker") {
            assert.equal(lstatSync(markerInPath).isSymbolicLink(), true, "软链标记随目录原样搬走，不能被解引用替换");
            assert.equal(readlinkSync(markerInPath), sourceMarkerFile);
          } else {
            const expectedMarker = kind === "fake-marker" ? "这不是 App 的所有权标记\n" : PANDOC_OWNER_CONTENT.slice(0, -1);
            assert.equal(readFileSync(markerInPath, "utf8"), expectedMarker);
          }
        }
      };

      // 1) 未装 / 停用删除路径：普通文件、软链、假标记一律不删、不清 clearSkillOverrides
      const cfg = seedPandocOverrides(home);
      const cfgBefore = readFileSync(cfg.configFile, "utf8");
      assert.equal(removeToolSkill({ home, engineDir: fakeEngine, skill: "cli-pandoc" }), false, `${kind}：removeToolSkill 不能动`);
      assert.equal(removeToolSkill({ home, skill: "cli-pandoc" }), false, `${kind}：不带 engineDir 也不能动`);
      assert.deepEqual(syncCliToolSkills({ appDir: join(home, "app-empty"), engineDir: fakeEngine, home }), { synced: [], removed: [] });
      assertOriginalTargetAt(target);
      assert.equal(readFileSync(cfg.configFile, "utf8"), cfgBefore, `${kind}：config.json 不能被清`);
      if (externalFilesBefore) {
        assert.deepEqual(readdirSync(external).sort(), externalFilesBefore, `${kind}：外部目录文件列表不能变`);
        assert.equal(readFileSync(join(external, "keep.txt"), "utf8"), `precious-${kind}`);
        assert.equal(readFileSync(join(external, ".zcode-builtin-owner"), "utf8"), externalMarkerContent);
      }

      // 2) 已装且开启首次同步：原样 rename 到扫描根外 skill-backups/cli-pandoc-user，再在原位置建全新的 App 目录；
      //    原位置上的用户覆盖迁到备份 SKILL.md 路径，App 路径不留用户旧禁用项。
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true, `${kind}：首次同步应成功`);
      const movedTo = join(skillBackupsRoot(home), "cli-pandoc-user");
      assertOriginalTargetAt(movedTo);
      assertAppPandocDir(fakeEngine, home);
      assert.deepEqual(readdirSync(skillsDir).sort(), ["cli-pandoc"], `${kind}：备份不留在技能扫描根`);
      const migrated = readConfig(home);
      const movedMd = join(movedTo, "SKILL.md");
      assert.deepEqual(migrated.skillOverrides, { [movedMd]: { enable: false }, [cfg.otherSkillMd]: { enable: false } }, `${kind}：skillOverrides 迁到备份路径`);
      assert.deepEqual(migrated.skills, { enabled: true, roots: ["/keep/roots"], [movedMd]: { enable: false } }, `${kind}：skills 迁到备份路径并保留 roots/enabled`);
      assert.deepEqual(migrated.skill, { [movedMd]: { enable: false }, [cfg.otherSkillMd]: { enable: false } }, `${kind}：skill 段迁到备份路径`);
      if (externalFilesBefore) {
        assert.deepEqual(readdirSync(external).sort(), externalFilesBefore, `${kind}：同步绝不能往软链外部目标写文件`);
        assert.equal(readFileSync(join(external, "keep.txt"), "utf8"), `precious-${kind}`);
        assert.equal(readFileSync(join(external, ".zcode-builtin-owner"), "utf8"), externalMarkerContent);
      }
    }
  });

  test("cli-pandoc 正常停用 / 卸载（启动对账、设置页开关、设置页卸载）只删 App 自有副本并清对应配置", () => {
    const fakeEngine = makeFakeEngine("pandoc-m1-lifecycle-engine", ["cli-pandoc"]);
    const { appDir } = makeFakeAppAndHome("pandoc-m1-lifecycle");
    // 设置页 server.mjs 固定用 <appDir>/files/home，这里按真实布局建 home，直接端到端走 server.mjs
    const home = join(appDir, "files", "home");
    mkdirSync(home, { recursive: true });

    // 先放一个同名用户目录和一份无关用户技能
    seedUserPandocDir(home);
    const otherDir = join(home, ".zcode", "skills", "my-own-skill");
    mkdirSync(join(otherDir, "references"), { recursive: true });
    writeFileSync(join(otherDir, "SKILL.md"), "my own skill\n");
    writeFileSync(join(otherDir, "references", "mine.md"), "unrelated user reference\n");

    installFakePandoc(appDir, { enabled: true });
    assert.deepEqual(syncCliToolSkills({ appDir, engineDir: fakeEngine, home }), { synced: ["cli-pandoc"], removed: [] });
    assertAppPandocDir(fakeEngine, home);
    const backupRoot = skillBackupsRoot(home);
    assertUserPandocFiles(join(backupRoot, "cli-pandoc-user"));

    const paths = seedPandocOverrides(home);
    // 再跑一次启动对账：仍只认 App 副本，不新增备份、不往扫描根写备份
    assert.deepEqual(syncCliToolSkills({ appDir, engineDir: fakeEngine, home }), { synced: ["cli-pandoc"], removed: [] });
    assert.deepEqual(readdirSync(backupRoot), ["cli-pandoc-user"]);
    assert.deepEqual(readdirSync(join(home, ".zcode", "skills")).sort(), ["cli-pandoc", "my-own-skill"]);

    // 1) 设置页拨关（内部调 removeToolSkill 不传 engineDir）→ 删 App 副本、清 App 覆盖，保留备份路径覆盖与无关技能
    assert.deepEqual(settingsSetEnabled("pandoc", false, { appDir, engineDir: fakeEngine }), { ok: true, name: "pandoc", enabled: false });
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-pandoc")), false, "停用后 App 自有副本该删");
    assertUserPandocFiles(join(backupRoot, "cli-pandoc-user"));
    assert.equal(readFileSync(join(otherDir, "references", "mine.md"), "utf8"), "unrelated user reference\n");
    let after = readConfig(home);
    assert.deepEqual(after.skillOverrides, {
      [paths.userBackupSkillMd]: { enable: false },
      [paths.otherSkillMd]: { enable: false },
    }, "停用只清 App cli-pandoc 的 skillOverrides，保留备份路径与其它技能覆盖");
    assert.deepEqual(after.skills, {
      enabled: true,
      roots: ["/keep/roots"],
      [paths.userBackupSkillMd]: { enable: false },
    });
    assert.deepEqual(after.skill, { [paths.otherSkillMd]: { enable: false } });
    assert.deepEqual(after.mcp, { servers: { keep: { type: "http", url: "http://127.0.0.1:9/mcp" } } });

    // 2) 停用期间用户又在原名字建了自己的目录（带禁用覆盖）→ 启动对账不删；重新打开时它搬到备份根 -user-2，
    //    禁用覆盖跟到 -user-2 备份路径，绝不留在 App 的 appSkillMd 上误禁 App 技能。
    seedUserPandocDir(home);
    writeConfig(home, { skillOverrides: { [paths.appSkillMd]: { enable: false }, [paths.otherSkillMd]: { enable: false } } });
    assert.deepEqual(syncCliToolSkills({ appDir, engineDir: fakeEngine, home }), { synced: [], removed: [] });
    assertUserPandocFiles(join(home, ".zcode", "skills", "cli-pandoc"));

    settingsSetEnabled("pandoc", true, { appDir, engineDir: fakeEngine });
    assertAppPandocDir(fakeEngine, home);
    assertUserPandocFiles(join(backupRoot, "cli-pandoc-user-2"));
    assertUserPandocFiles(join(backupRoot, "cli-pandoc-user"));
    assert.deepEqual(scanSkillEntries(join(home, ".zcode", "skills")).filter((s) => s.name === "cli-pandoc").length, 1, "扫描根只发现一个 cli-pandoc");
    const backup2Md = join(backupRoot, "cli-pandoc-user-2", "SKILL.md");
    after = readConfig(home);
    assert.deepEqual(after.skillOverrides, { [backup2Md]: { enable: false }, [paths.otherSkillMd]: { enable: false } }, "第二次碰撞的禁用覆盖迁到 -user-2 备份，App 技能不被误禁");

    // 3) 设置页卸载 → 只删 App 副本；两份用户备份（和它们的禁用覆盖）与无关用户技能都在，且备份不复活进扫描根
    assert.deepEqual(settingsRemove("pandoc", { appDir, engineDir: fakeEngine }), { ok: true, name: "pandoc" });
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-pandoc")), false, "卸载后 App 自有副本该删");
    assertUserPandocFiles(join(backupRoot, "cli-pandoc-user"));
    assertUserPandocFiles(join(backupRoot, "cli-pandoc-user-2"));
    assert.equal(readFileSync(join(otherDir, "references", "mine.md"), "utf8"), "unrelated user reference\n");
    after = readConfig(home);
    assert.deepEqual(after.skillOverrides, { [backup2Md]: { enable: false }, [paths.otherSkillMd]: { enable: false } }, "卸载只清 App 覆盖，备份与其它技能的禁用覆盖都保留");

    // 4) 目标不是有效 App 目录（这里已不存在）时，即使 config 里有同名路径覆盖也不清；再开启也不复活用户备份进扫描根、不新增备份
    writeConfig(home, { skillOverrides: { [paths.appSkillMd]: { enable: false } } });
    assert.equal(removeToolSkill({ home, skill: "cli-pandoc" }), false);
    assert.deepEqual(readConfig(home), { skillOverrides: { [paths.appSkillMd]: { enable: false } } });

    writeConfig(home, { skillOverrides: {} });
    installFakePandoc(appDir, { enabled: true });
    assert.deepEqual(syncCliToolSkills({ appDir, engineDir: fakeEngine, home }), { synced: ["cli-pandoc"], removed: [] });
    assertAppPandocDir(fakeEngine, home);
    assert.deepEqual(readdirSync(backupRoot).sort(), ["cli-pandoc-user", "cli-pandoc-user-2"], "重新开启不新增备份");
    assert.deepEqual(readdirSync(join(home, ".zcode", "skills")).sort(), ["cli-pandoc", "my-own-skill"], "用户备份不复活进技能扫描根");
  });

  test("cli-pandoc P1-2：skillOverrides / skills / skill 值类型与禁用语义原样保留（含软链 home 别名键），broken config 回滚不动用户目录", () => {
    const fakeEngine = makeFakeEngine("pandoc-p12-config-engine", ["cli-pandoc"]);

    // A：三种覆盖值类型（对象带自定义字段、布尔 false、enable:true）在 skillOverrides / skills / skill 中各归各位，不因搬移改变含义；home 软链别名键也认。
    {
      const { home } = makeFakeAppAndHome("pandoc-p12-config-a");
      const userDir = seedUserPandocDir(home);
      const aliasHome = `${home}-alias`;
      symlinkSync(home, aliasHome);
      const aliasMd = join(aliasHome, ".zcode", "skills", "cli-pandoc", "SKILL.md");
      const directMd = join(userDir, "SKILL.md");
      const untouchedMd = join(home, ".zcode", "skills", "unrelated", "SKILL.md");
      writeConfig(home, {
        skillOverrides: { [aliasMd]: { enable: false, custom: "keep-me" } },
        skills: { enabled: true, roots: ["/keep"], [directMd]: false },
        skill: { [directMd]: { enable: true }, [untouchedMd]: { enable: false } },
      });
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), true);
      const backupDir = join(skillBackupsRoot(home), "cli-pandoc-user");
      const backupMd = join(backupDir, "SKILL.md");
      assertUserPandocFiles(backupDir);
      const conf = readConfig(home);
      // 三段各自独立迁移且原值类型不变：skillOverrides 对象（含自定义字段）、skills 布尔 false、skill 的 enable:true 原样保留互不串段。
      assert.deepEqual(conf.skillOverrides, { [backupMd]: { enable: false, custom: "keep-me" } });
      assert.deepEqual(conf.skills, { enabled: true, roots: ["/keep"], [backupMd]: false });
      assert.deepEqual(conf.skill, { [backupMd]: { enable: true }, [untouchedMd]: { enable: false } });
      // 技能扫描根只有 App 的 cli-pandoc；用 home 别名（realpath 同源）判禁用的 disabledPaths 也不含 App 路径。
      const disabledKeys = Object.entries(conf.skillOverrides).filter(([, v]) => v && v.enable === false).map(([k]) => k);
      assert.ok(!disabledKeys.includes(directMd), "用户旧禁用键不能留在 App SKILL.md 路径上");
      assert.ok(!disabledKeys.some((k) => k.endsWith("/skills/cli-pandoc/SKILL.md")), "任何别名形式的禁用路径都不能指向 App 技能目录");
    }

    // B：config.json 损坏（broken）时迁移抛错并回滚目录改名：用户目录仍在原位、内容原样、App 不覆盖、没有残留备份目录。
    {
      const { home } = makeFakeAppAndHome("pandoc-p12-broken-cfg");
      const userDir = seedUserPandocDir(home);
      mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
      writeFileSync(join(home, ".zcode", "cli", "config.json"), "{ broken json !!!");
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), false, "config 损坏无法安全迁移覆盖时宁可不同步也不冒误禁风险");
      assertUserPandocFiles(userDir);
      assert.equal(existsSync(join(userDir, ".zcode-builtin-owner")), false, "失败回滚后用户目录里不能残留 App owner 标记");
      assert.equal(existsSync(skillBackupsRoot(home)), false, "回滚后不留空备份残留目录里的内容");
      assert.equal(existsSync(join(home, ".zcode", "skills", "cli-pandoc-user")), false);
    }
  });

  test("仅源目录带 owner 标记才启用保护：临时去掉源标记后 syncToolSkill 回到旧行为（不 rename）", () => {
    const fakeEngine = makeFakeEngine("pandoc-m1-unmarked-source-engine", ["cli-pandoc"]);
    unlinkSync(join(pandocSourceDir(fakeEngine), ".zcode-builtin-owner"));

    // 真实目录：原地镜像同步，不搬成 -user，也不生成标记
    const { home: dirHome } = makeFakeAppAndHome("pandoc-m1-unmarked-dir");
    const dirTarget = join(dirHome, ".zcode", "skills", "cli-pandoc");
    mkdirSync(dirTarget, { recursive: true });
    writeFileSync(join(dirTarget, "SKILL.md"), "user version");
    writeFileSync(join(dirTarget, "stale.md"), "stale");
    assert.equal(syncToolSkill({ engineDir: fakeEngine, home: dirHome, skill: "cli-pandoc" }), true);
    assert.equal(existsSync(join(dirHome, ".zcode", "skills", "cli-pandoc-user")), false);
    assert.equal(existsSync(join(dirTarget, "stale.md")), false);
    assert.equal(existsSync(join(dirTarget, ".zcode-builtin-owner")), false);
    assert.equal(readFileSync(join(dirTarget, "SKILL.md"), "utf8"), readFileSync(join(pandocSourceDir(fakeEngine), "SKILL.md"), "utf8"));

    // 普通文件与软链：照旧不动并返回 false，不搬名字
    for (const kind of ["file", "symlink"]) {
      const { home } = makeFakeAppAndHome(`pandoc-m1-unmarked-${kind}`);
      const skillsDir = join(home, ".zcode", "skills");
      mkdirSync(skillsDir, { recursive: true });
      const target = join(skillsDir, "cli-pandoc");
      const external = join(home, "external-unmarked");
      mkdirSync(external, { recursive: true });
      if (kind === "file") writeFileSync(target, "keep plain file");
      else symlinkSync(external, target);
      assert.equal(syncToolSkill({ engineDir: fakeEngine, home, skill: "cli-pandoc" }), false);
      assert.equal(existsSync(join(skillsDir, "cli-pandoc-user")), false);
      if (kind === "file") assert.equal(readFileSync(target, "utf8"), "keep plain file");
      else assert.equal(lstatSync(target).isSymbolicLink(), true);
    }
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`ok：${passed} 组检查全部通过`);
