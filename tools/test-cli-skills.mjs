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
  realpathSync,
  rmSync,
  symlinkSync,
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
const { safeRemoveDirectory, syncDirectory } = await import(
  join(engineDir, "builtin-skills.mjs")
);

const EXPECTED_SKILLS = ["cli-curl", "cli-dart", "cli-dotnet", "cli-ffmpeg", "cli-imagemagick", "cli-jdk", "cli-latex", "cli-libtv", "cli-ocr", "cli-octave", "cli-php", "cli-python", "cli-r", "cli-rust", "cli-sqlline", "cli-ssh"];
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

try {
  // ── 1. 十六份随行技能静态规范与正文要点 ──────────────────────────────────

  test("十六份随行技能目录、references、文件头（name/description/when_to_use）与行数上限", () => {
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
    assert.ok(mdFiles.length >= 18, "应当至少有 16 份 SKILL.md + 2 份 references");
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
      "16 个",
    ]) {
      assert.ok(text.includes(needed), `cli-ssh 缺少「${needed}」`);
    }
    for (const stale of ["省着用", "大活优先", "cli_install", "/Users/", "Redmi", "HyperOS", "12 GB", "没有项目依赖目录", "外置工具清单共 17 个", "17 个"]) {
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
    ]) {
      assert.ok(text.includes(needed), `cli-imagemagick 缺少「${needed}」`);
    }
    // 这是图像工具，不是数值计算；没有档位的数值工具词、别的工具的内部字段、旧的 ImageMagick 6 说法都不该出现。
    // 预留 512 MB / 看门狗 1.5 GB 已在上面 needed 里钉住；「约 X MB」这里不断言。
    for (const stale of ["科学计算", "12 GB", "6.9.11", "待填", "passthrough", "depsSubdir", "cli_install", "/Users/", "没有项目依赖目录"]) {
      assert.ok(!text.includes(stale), `cli-imagemagick 里不该出现：「${stale}」`);
    }
    assert.ok(!/(?<!image)magick/i.test(text), "cli-imagemagick 里不该再用 magick 当主入口");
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
      "16 个",
      "cc sqlline",
      "builtin",
      "转递",
    ]) {
      assert.ok(text.includes(needed), `cli-sqlline 缺少「${needed}」`);
    }
    // 旧的「只带 SQLite 一个驱动」说法和旧的 15 / 16 MB 数字都清掉了；别的内置工具词、本机路径、管理工具名不许混进来。
    for (const stale of ["只带 SQLite 一个驱动", "连不了 MySQL", "只带了 SQLite", "15 MB", "16 MB", "cli_install", "/Users/", "待填", "passthrough", "depsSubdir", "待真机核", "没有项目依赖目录", "外置工具清单共 17 个", "17 个"]) {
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
    ]) {
      assert.ok(text.includes(needed), `cli-ocr 缺少「${needed}」`);
    }
    for (const stale of ["175 MB", "没有项目依赖目录", "/Users/", "cli_install", "Redmi", "HyperOS"]) {
      assert.ok(!text.includes(stale), `cli-ocr 里不该出现：「${stale}」`);
    }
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

  test("十六份随行技能每份都写了 zc-tool run / cc / builtin+转递 三样，统一实际 PATH 与边界，且版本钉死不升版", () => {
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
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`ok：${passed} 组检查全部通过`);
