// CLI 环境：能装哪些工具（清单）、已经装了哪些（注册表）、开关标记、各自的目录。1.6.7。
//
// 目录（都在 App 私有目录里）：
//   files/cli/<名字>/            程序本体（护栏里是受保护目录：模型只读，装和删由引擎做）
//   files/cli/.disabled/<名字>   停用标记（0 字节文件；存在才算停用，老用户升级不会被误拦）
//   files/cli-home/<名字>/       这个工具自己的家（凭据、缓存；护栏里是秘密目录，模型连读都不许，
//                                只有这个工具的进程能读写——见 guard.c 的 cliHome 例外）
//   files/cli/registry.json      已装的清单（名字、版本、装的时间、入口、开关、档位、随行技能）
//
// 清单（CATALOG）是**精选目录**：只能按名字装，不能传任意网址。所有来源下下来的包都要过 sha256 和字节数校验。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MB = 1024 * 1024;

function makeUrls(officialUrl, mirrors = []) {
  return [officialUrl, ...mirrors];
}

const LIBTV_URL = "https://liblibai-web-static.liblib.cloud/cli/1.2.0/libtv-linux-arm64.zip";
const LIBTV_MIRRORS = [];

const PYTHON_URL =
  "https://github.com/astral-sh/python-build-standalone/releases/download/20261211/cpython-3.13.18%2B20261211-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz";
// 备用来源：GitHub 的加速镜像，地址是「镜像站 + 官方地址」。2026-12-14 实测这两个能下、返回的字节和官方地址一致
// （下载后照样按 sha256 和字节数核对，对不上就删包换下一个来源）。国内手机上直连 GitHub Releases 常常下不动。
const PYTHON_MIRRORS = [`https://ghproxy.net/${PYTHON_URL}`, `https://gh-proxy.com/${PYTHON_URL}`];

const FFMPEG_URL =
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-linuxarm64-gpl-9.1.tar.xz";
const FFMPEG_MIRRORS = [`https://ghproxy.net/${FFMPEG_URL}`, `https://gh-proxy.com/${FFMPEG_URL}`];

export const CATALOG = [
  {
    name: "libtv",
    displayName: "libtv",
    // glibc：官方 Linux 版，走 libzccli 启动器（glibc 2.31 + 垫片 + glibc 版护栏）。
    kind: "glibc",
    version: "1.2.0",
    displayVersion: "1.2.0",
    description: "LibTV 命令行：操作 LibTV 的画布、生成图片 / 视频、下载产物。用法见它自己的 --help。",
    url: LIBTV_URL,
    mirrors: LIBTV_MIRRORS,
    urls: makeUrls(LIBTV_URL, LIBTV_MIRRORS),
    sha256: "d5646d2114c5f0d835edd07d315cb8c832de519f64715a5fa74a26a0ee07a164",
    bytes: 27907178,
    downloadBytes: 27907178,
    installedBytes: 69 * MB,
    archive: "zip-single",
    // 压缩包里的路径。安装时只取这一个文件，别的不要。
    entry: "libtv-linux-arm64/libtv",
    executable: "bin/libtv",
    hasAuth: true,
    skill: "cli-libtv",
    modes: null,
    defaultMode: null,
    memoryMb: 128,
    rssLimitKb: null,
    license: "LibTV 官方条款",
    upstream: "https://www.liblib.art/",
    memoryNote: "",
    note: "第一次用要先 `libtv login`（浏览器或手机号），登录凭据存在它自己的家里。",
  },
  {
    name: "python",
    displayName: "Python（外置）",
    kind: "glibc",
    version: "3.13.18",
    displayVersion: "3.13.18",
    description: "外置 Python 3.13（支持 pip 安装第三方包、运行子进程和内置环境没有的库）。",
    url: PYTHON_URL,
    mirrors: PYTHON_MIRRORS,
    urls: makeUrls(PYTHON_URL, PYTHON_MIRRORS),
    sha256: "6e0b9d535850b27141d953ebeec44a92e6bef5fe4e72987b14527e4942b1e6f9",
    bytes: 27394787,
    downloadBytes: 27394787,
    installedBytes: 75 * MB,
    archive: "tar-gz-tree",
    entry: "python/",
    stripPrefix: "python/",
    executable: "bin/python3.13",
    hasAuth: false,
    skill: "cli-python",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 256,
    rssLimitKb: 1_048_576,
    depsSubdir: "py-ext",
    userBase: true,
    license: "PSF-2.0",
    upstream: "https://github.com/astral-sh/python-build-standalone",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
    note: "安装第三方包请用 `python -m pip install --user`，包会存到当前项目的依赖目录。",
  },
  {
    name: "ffmpeg",
    displayName: "ffmpeg",
    kind: "glibc",
    version: "n9.1-7-gb19b76de55",
    displayVersion: "9.1",
    description: "外置 ffmpeg 9.1：补足内置媒体工具做不到的无损快剪、MP3/GIF/MKV、软字幕轨、4K、不变调变速等能力。",
    url: FFMPEG_URL,
    mirrors: FFMPEG_MIRRORS,
    urls: makeUrls(FFMPEG_URL, FFMPEG_MIRRORS),
    sha256: "4d1269102e02fc809d6564c8c914b955e8210c7cda4a0ae6abaa8601a6388c0f",
    bytes: 54513760,
    downloadBytes: 54513760,
    installedBytes: 130 * MB,
    archive: "tar-xz-pick",
    entry: "bin/ffmpeg",
    pick: [
      { suffix: "/bin/ffmpeg", dest: "bin/ffmpeg", mode: 0o755 },
      { suffix: "/LICENSE.txt", dest: "LICENSE.txt", mode: 0o644 },
    ],
    executable: "bin/ffmpeg",
    hasAuth: false,
    skill: "cli-ffmpeg",
    modes: ["necessary", "heavy"],
    defaultMode: "necessary",
    memoryMb: 512,
    rssLimitKb: 1_572_864,
    depsSubdir: "ffmpeg-cache",
    license: "GPL-3.0-or-later",
    upstream: "https://github.com/FFmpeg-Builds/FFmpeg-Builds",
    memoryNote: "建议 12 GB 内存及以上的手机使用，尤其是处理高分辨率视频时。",
    note: "独立下载、独立子进程执行（GPL-3.0-or-later）。",
  },
];

/** 这个工具的目录（App 目录下的 files/cli/<名字>）。 */
export function toolDir(appDir, name) {
  return join(appDir, "files", "cli", name);
}

/** 这个工具的家目录。 */
export function homeDir(appDir, name) {
  return join(appDir, "files", "cli-home", name);
}

/** 注册表文件路径。 */
export function registryFile(appDir) {
  return join(appDir, "files", "cli", "registry.json");
}

/** 停用标记目录（files/cli/.disabled）。 */
export function disabledDir(appDir) {
  return join(appDir, "files", "cli", ".disabled");
}

/** 某个工具的停用标记文件（0 字节文件存在才算停用）。 */
export function disabledFile(appDir, name) {
  return join(disabledDir(appDir), name);
}

/** 工具是否被停用（负向标记：文件存在才算停用，老用户升级没有该文件不会被误拦）。 */
export function isDisabled(appDir, name) {
  return existsSync(disabledFile(appDir, name));
}

/** 设置或清除停用标记（true = 写 0 字节文件；false = 删文件）。 */
export function setDisabled(appDir, name, disabled) {
  const file = disabledFile(appDir, name);
  if (disabled) {
    mkdirSync(disabledDir(appDir), { recursive: true });
    writeFileSync(file, "");
  } else {
    rmSync(file, { force: true });
  }
}

/** 已装的清单：{ [名字]: { name, version, kind, installedAt, executable, sha256, enabled, mode, skill } }。读不出来就当空的。 */
export function readRegistry(appDir) {
  try {
    const parsed = JSON.parse(readFileSync(registryFile(appDir), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // 文件不在、或者坏了：当作没装
  }
  return {};
}

/** 写注册表：先写临时文件、再改名（不让看的人读到半截）。 */
export function writeRegistry(appDir, registry) {
  const file = registryFile(appDir);
  mkdirSync(join(appDir, "files", "cli"), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(registry, null, 2) + "\n");
  renameSync(temporary, file);
}

/** 清单里的条目（按名字）。没装过、或者清单里没有，返回 undefined。 */
export function catalogEntry(name) {
  return CATALOG.find((entry) => entry.name === name);
}

/**
 * 归一化单条注册表记录（全链路唯一实现，不改写磁盘上的注册表）：
 * - enabled: 只有严格的 false 才算关，缺字段一律 true（1.6.6 老用户 libtv 保持开启）
 * - mode: 只对清单声明了 modes 的工具有效；缺字段或非法值回落 defaultMode；无 modes 一律 null
 * - skill: 以清单为准
 */
export function normalizeRecord(entry, record) {
  const raw = record && typeof record === "object" ? record : {};
  const enabled = raw.enabled !== false;
  let mode = null;
  if (entry && Array.isArray(entry.modes) && entry.modes.length > 0) {
    mode = entry.modes.includes(raw.mode) ? raw.mode : (entry.defaultMode ?? entry.modes[0]);
  }
  const skill = entry ? (entry.skill ?? null) : (raw.skill ?? null);
  return {
    name: raw.name ?? entry?.name ?? "",
    version: raw.version ?? "?",
    kind: raw.kind ?? entry?.kind ?? "glibc",
    installedAt: raw.installedAt ?? null,
    executable: raw.executable ?? entry?.executable ?? "",
    sha256: raw.sha256 ?? null,
    enabled,
    mode,
    skill,
  };
}

/** 目录占多少字节（不跟符号链接；读不了的项跳过）。 */
export function directorySize(path) {
  let total = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) walk(full);
        else total += statSync(full).size;
      } catch {
        // 读不了就不算
      }
    }
  };
  walk(path);
  return total;
}

/** 删一个目录（不存在也算成功）。 */
export function removeDirectory(path) {
  if (!existsSync(path)) return;
  rmSync(path, { recursive: true, force: true });
}

/**
 * 已装的工具（归一化后的数组，含 broken 标记）。
 * broken 为 true 表示注册表里有记录，但程序入口文件已不存在。
 */
export function installedTools(appDir) {
  const registry = readRegistry(appDir);
  const result = [];
  for (const [name, record] of Object.entries(registry)) {
    const entry = catalogEntry(name);
    const normalized = normalizeRecord(entry, { ...record, name });
    const dir = toolDir(appDir, name);
    const executablePath = normalized.executable ? join(dir, normalized.executable) : "";
    const broken = !executablePath || !existsSync(executablePath);
    const home = homeDir(appDir, name);
    const installedBytes = broken ? 0 : directorySize(dir);
    const homeBytes = directorySize(home);
    result.push({
      ...normalized,
      displayName: entry?.displayName ?? name,
      displayVersion: entry?.displayVersion ?? normalized.version,
      modes: entry?.modes ?? null,
      hasAuth: Boolean(entry?.hasAuth),
      installedBytes,
      homeBytes,
      bytes: installedBytes + homeBytes,
      broken,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "en"));
}
