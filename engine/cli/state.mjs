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

// curl 是本项目自己重打包的（tools/build-curl-package.py 出包）。包放在本项目的腾讯云 COS 上（和 App 更新同一条通道，
// 国内直连、匿名可读；2026-12-15 起）：GitHub Releases 那个地址没发出来的时候，设置页装 curl 会 404，所以主地址不用它。
// GitHub Releases（tag cli-curl-v1）+ ghproxy 镜像留作备用源——哪天发布了就自动能用，没发时测速那一步会跳过它。
// Debian 11 的 27 个包原文件未改，许可全文在包内 LICENSES/。
const CURL_COS_URL =
  "https://tuyaos-update-1443675672.cos.ap-guangzhou.myqcloud.com/apps/tuya-zcode-android/cli/curl-7.74.0-deb11-arm64.tar.gz";
const CURL_GITHUB_URL = "https://github.com/TANGZHUO12/zcode-android/releases/download/cli-curl-v1/curl-7.74.0-deb11-arm64.tar.gz";
const CURL_URL = CURL_COS_URL;
const CURL_MIRRORS = [CURL_GITHUB_URL, `https://ghproxy.net/${CURL_GITHUB_URL}`];

// Rust：官方的合并安装包（rustc + rust-std + cargo + rust-docs + rustfmt + clippy 都在里面），只取要用的三个组件；
// 镜像 rsproxy.cn 是同一份字节（真机实测 2.2 MB/s，官方源只有 20 KB/s），下完照样按 sha256 和字节数核对。
const RUST_URL = "https://static.rust-lang.org/dist/2026-11-27/rust-1.100.1-aarch64-unknown-linux-gnu.tar.xz";
const RUST_MIRRORS = ["https://rsproxy.cn/dist/2026-11-27/rust-1.100.1-aarch64-unknown-linux-gnu.tar.xz"];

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
  },
  {
    name: "curl",
    displayName: "curl",
    kind: "glibc",
    version: "7.74.0",
    displayVersion: "7.74.0",
    description: "外置 curl 7.74.0（Debian 11 官方包重打包）：完整的命令行 HTTP / HTTPS 客户端，能上传、断点续传、带 cookie、看响应头和握手耗时，补足内置 fetch 做不到的。",
    url: CURL_URL,
    mirrors: CURL_MIRRORS,
    urls: makeUrls(CURL_URL, CURL_MIRRORS),
    sha256: "71947c5806c04b4bb0ee32dc6981c78bb85505382750ef2eb837e3ca7d7cbfbe",
    bytes: 6219334,
    downloadBytes: 6219334,
    installedBytes: 15 * MB,
    archive: "tar-gz-tree",
    stripPrefix: "curl/",
    executable: "bin/curl",
    hasAuth: false,
    skill: "cli-curl",
    modes: null,
    defaultMode: null,
    memoryMb: 64,
    rssLimitKb: null,
    license: "curl 许可（MIT 式）+ 各依赖库许可见包内 LICENSES/",
    upstream: "https://curl.se/",
    // 没装或被停用时，命令行里的 curl 回落到系统自带的那个（系统有才回；cli_run 那条路不回落）。
    systemFallback: "/system/bin/curl",
    memoryNote: "",
  },
  {
    name: "rust",
    displayName: "Rust（外置）",
    kind: "glibc",
    version: "1.100.1",
    displayVersion: "1.100.1",
    description: "官方 Rust 工具链（rustc / cargo / 标准库）：写、编、跑 Rust 工程；编出来的程序可以在当前工作区里直接运行。",
    url: RUST_URL,
    mirrors: RUST_MIRRORS,
    urls: makeUrls(RUST_URL, RUST_MIRRORS),
    sha256: "480fe52727ce7372f0b2597c24e462bb3f25d1dc534a05c3e003cf7254e69153",
    bytes: 189056720,
    downloadBytes: 189056720,
    installedBytes: 506 * MB,
    archive: "tar-xz-pick",
    // 只取 rustc、rust-std、cargo 三个组件，叠到工具目录根上（官方的 install.sh 也是这么装的：rustc 靠自己的路径找 sysroot）。
    // rust-docs（解压后 1.2 GB）、rustfmt、clippy、rust-analyzer 这些不要。
    pick: [
      { subtree: "rustc", dest: "" },
      { subtree: "rust-std-aarch64-unknown-linux-gnu/lib", dest: "lib" },
      { subtree: "cargo", dest: "" },
    ],
    // 入口是包装程序（工具自带的附件里）：它负责把链接器和依赖目录告诉真正的 cargo / rustc。
    executable: "bin/cargo-shim",
    programs: { rustc: "bin/rustc-shim", cargo: "bin/cargo-shim" },
    support: "rust-support",
    hasAuth: false,
    skill: "cli-rust",
    modes: null,
    defaultMode: null,
    // 启动前要给这个工具预留多少内存：按设备总内存的 18% 算（2026-12-15 用户定的比例口径）。
    // 固定值不合适：2 GB 时这台 7.8 GB 平板会话一忙就被 45% 预算拒（后台常驻 1.2–1.5 GB），1 GB 又没法照搬到别的内存规格。
    // 按比例后「让不让起」的条件是「后台占用 ≤ 总内存的 27%」，所有手机一个口径。真正的硬限是 cli_run 的 3 GB 看门狗（下一行）。
    memoryPercent: 18,
    rssLimitKb: 3_145_728,
    depsSubdir: "rust-cache",
    // 会编译：启动器放行「当前工作区里编出来的 glibc 程序」（cargo run / cargo test / build script）。
    builds: true,
    // 嵌套启动（cargo 起 rustc、rustc 起链接器、cargo 起 build script）时原样传给子进程的环境变量前缀：
    // cargo 给 build script 的 CARGO_* / OUT_DIR / TARGET / HOST / OPT_LEVEL / PROFILE / DEBUG，给 rustc 的 RUSTC / RUSTFLAGS。
    passthrough: ["CARGO", "RUST", "OUT_DIR", "TARGET", "HOST", "OPT_LEVEL", "PROFILE", "DEBUG"],
    license: "MIT OR Apache-2.0",
    upstream: "https://www.rust-lang.org/",
    memoryNote: "建议 12 GB 内存及以上的手机使用。",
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
      // 多个入口（相对工具目录的路径）：cli_run 用 program 选，shell 函数一个入口一个函数。
      programs: entry?.programs ?? null,
      hasAuth: Boolean(entry?.hasAuth),
      installedBytes,
      homeBytes,
      bytes: installedBytes + homeBytes,
      broken,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "en"));
}
