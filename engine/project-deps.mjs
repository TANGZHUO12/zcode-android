#!/usr/bin/env node
// 「项目级依赖」：JDK、Kotlin 编译器、Gradle 这些工具包按项目下载、校验、安装（1.6.0，用户 2026-12-09 定）。
//
// 为什么要这么做：安装包里只带一个很小的启动器（libzcjava.so，见 tools/native/java.c），工具包本体不进安装包——
// JDK 一个就 50MB、Gradle 130MB，都塞进安装包不现实；也不做成全局的：用户定了「它不能是全局包，它必须是项目依赖」。
// 所以和 Go 的缓存一样，放在**当前项目自己的缓存目录**下面（~/.zcode/projects/<名字>/deps/<包名>/，
// 目录怎么算见 project-tools.mjs 的 zc_project_cache），和这个项目的 node_modules 一样是项目级的，
// 在「设置 → 项目管理」里一起看大小、一起清理（工具包就是依赖，没有单独的规矩）。
//
// 从哪下（用户定的顺序，见 docs/01 的 A70 ⑤）：默认源不行就换清单里的备用源；都不行，AI 可以自己找同一个文件
// 或用用户已经下载好的本地文件。**来源可以换，校验不能省**：每个包的版本、大小、sha256 写死在下面的清单里，
// 从任何来源装之前都要对得上，对不上就不装，并说清是哪个来源、哪个文件、差在哪。
//
// 用法（命令行；也由 java-tools.mjs 写进 ~/.bashrc 的 java / javac / gradle 这些函数调用）：
//   node project-deps.mjs ensure  <包> [--source 文件 | --url 地址]   装过就直接给目录；没装过就下载安装，成功后把目录打出来
//   node project-deps.mjs home    <包>                    只查：装了给目录（退出码 0），没装退出码 3，不去下载
//   node project-deps.mjs install <包> [--source 文件 | --url 地址]   一定重装（已经装着也不动，除非加 --force）
//   node project-deps.mjs status  [<包>]                  列出装了什么（JSON）
//   node project-deps.mjs sources <包>                    列出这个包的来源和校验值（给模型看的）
//
// `--url` 给模型用来「挑快的」：可以指定任意镜像（仓库根，以 / 结尾）或主包的完整地址；
// 下载后照样按清单里的 sha256 / 大小校验，对不上不装。默认来源连续 15 秒没数据或平均低于
// 50 KB/s 会自动放弃、换下一个（阈值可用 ZCODE_DEP_STALL_MS / ZCODE_DEP_MIN_BYTES_PER_SEC 调）。
//
// 「Python 包组」（py-data = matplotlib 那一组，py-pdf = pypdf；1.6.1）是同一个思路的另一种包：它不是单个压缩包，而是一组
// 钉死的 wheel（清单在 engine/deps/python-wheels.json，按包名分段），装的时候逐个下载、逐个校验，再解到
// <项目缓存>/deps/<包名>/site-packages。不跑 pip、不做依赖解析。它的「身份证」是每个 wheel 的 sha256，
// 所以顶层 sha256 那一套判定按 kind 分开做。
// Chaquopy 的 wheel 只有单源、实测单连接 10–14 KB/s：单源慢了会沿同一个地址分段并发下（ZCODE_DEP_RANGED=0 可关，
// ZCODE_DEP_SEGMENTS 调段数，默认 16）。
//
// 「安卓 SDK 骨架」（1.6.5，android-sdk）是同一个位置、同一个管理办法的另一种包：它不下载，按固定模板当场拼出来
// （platforms/android-35、build-tools/34、35、36——详见下面的 SDK_LAYOUT 和 docs/1.6.5 第五节）。
// 安卓的构建插件开工前只「点名」检查 SDK 里二十来样东西在不在，真正用到的只有 aapt2（安装包里有）和两三个小文件；
// android.jar 直接链接到安装包里的那一份，所以一个项目只占约 1.5MB（不重复算那 27MB）。
// 它的两个链接指向安装库目录（覆盖安装后会变），所以 zc_dep_ensure android-sdk 每次都让安装器核对一遍。
//
// 老用户升级（1.6.4 → 1.6.5）：1.6.4 装过的 JDK 少了 lib/libinstrument.so（Gradle 起步必用）。发现缺了不重装 JDK，
// 只从同一个 .deb 里解出这一个文件补进去（不删、不动 JDK 里的其它文件）；补下来的 43KB 存一份到
// ~/.zcode-android/deps-cache/jdk-repair/，别的老项目就不用再下 92MB 的整包了。
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { inflateRawSync, crc32 } from "node:zlib";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { INSTRUMENT, JDWP, convertTermuxDeb, extractDebMember, fileSha256Sync, patchRunpath } from "./deps/termux-deb.mjs";
import { installWheels, validateWheel } from "./deps/python-wheels.mjs";
import { normalizeProjectRoot } from "./project-tools.mjs";

const TERMUX_DEBS = "https://packages.termux.dev/apt/termux-main/";
const TERMUX_TUNA = "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/";
const TERMUX_USTC = "https://mirrors.ustc.edu.cn/termux/apt/termux-main/";
const TERMUX_BFSU = "https://mirrors.bfsu.edu.cn/termux/apt/termux-main/";
const TERMUX_NJU = "https://mirrors.nju.edu.cn/termux/apt/termux-main/";
// 阿里云的 Termux 镜像路径和别的镜像不一样：是 /termux/termux-main/（没有 apt/）。
const TERMUX_ALIYUN = "https://mirrors.aliyun.com/termux/termux-main/";

/**
 * 项目级 Python 包的 wheel 清单：engine/deps/python-wheels.json 是唯一来源（纯 JSON，tools/fetch-python-wheels.py
 * 也读它）。放在单独的 JSON 里而不是写在这个文件里，是因为下载/核对工具要能确定地读同一份东西。
 * 清单是**按包名分段的对象**：{ "<包名>": { label, version, note?, wheels: [{ name, file, sha256, bytes, sources }] } }。
 * 包名就是安装目录名（<项目缓存>/deps/<包名>）和 zc_dep_install 的参数。每段展开成一个 kind: "python-wheels" 的
 * DEPS 条目；加一组包只改 JSON，这里不用动。
 */
const PY_WHEELS = JSON.parse(readFileSync(new URL("./deps/python-wheels.json", import.meta.url), "utf8"));

/** 清单里的一个分段 → 一个 DEPS 条目。[id] 是包名（也是 <项目缓存>/deps/<包名> 那个目录名）。 */
function wheelDep(id, group) {
  const megabytes = group.wheels.reduce((sum, wheel) => sum + wheel.bytes, 0) / 1048576;
  return {
    id,
    label: group.label,
    version: group.version,
    kind: "python-wheels",
    // 解出来的目录名：<项目缓存>/deps/<包名>/site-packages。zcode_runner 按包名找（见它的 PROJECT_PACKAGES）。
    sitePackages: "site-packages",
    wheels: group.wheels,
    bytesHint: `约 ${megabytes >= 10 ? Math.round(megabytes) : megabytes.toFixed(1)} MB`,
    // 展平出一份来源清单：sources 子命令和通用检查要能像别的包一样看到「从哪下」。
    sources: group.wheels.flatMap((wheel) => (wheel.bundled
      ? [{ url: `随安装包带：${wheel.bundled}`, note: `${wheel.name}：不用下载`, bundled: true }]
      : wheel.sources.map((source) => ({ url: source.url, note: `${wheel.name}：${source.note}` })))),
  };
}

/**
 * 清单。sha256 / bytes 是这个包的身份证：改了版本就要一起改这两项（不然谁都能往这里塞一个包）。
 * `__TBD__` 是「还没填」的占位：tools/test-project-deps.mjs 见到它就失败，包也就装不了。
 * strip：压缩包里每个路径开头要去掉几层目录（Gradle 的包是 gradle-9.9.3/…，去掉一层之后根目录里才是 lib/、bin/）。
 *
 * 来源（用户 2026-12-09 定，见 docs/01 A78）：**只用公开外源，不再放咱们自己的服务器**。
 * JDK 是 Termux 官方仓库的 `.deb`，下载后在项目缓存里按固定步骤转换（engine/deps/termux-deb.mjs）。
 * 镜像上的文件必须和清单里的 sha256、大小逐字节一致；任何来源对不上都不装。
 */
export const DEPS = [
  {
    id: "jdk",
    label: "JDK 17",
    version: "17.0.21.1",
    kind: "termux-deb",
    file: "openjdk-17_17.0.21.1_aarch64.deb",
    path: "pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb",
    sha256: "2a5d2dd9da2bca153877b664a100495262562c4a7bb6c850b00c1d6412b4c6b8",
    bytes: 96280964,
    strip: 0,
    bytesHint: "约 92 MB（转换后约 148 MB）",
    // 转换还要三个同一个仓库池子里的包。解出来的文件也钉了 sha256 / 大小。
    extra: [
      {
        name: "zlib",
        file: "zlib_1.4_aarch64.deb",
        path: "pool/main/z/zlib/zlib_1.4_aarch64.deb",
        sha256: "e3027565ae50bcd8ba5113c988b589754ae192c9cc3e6afbe3e4ed7c06b2598e",
        bytes: 63780,
        member: "data/data/com.termux/files/usr/lib/libz.so.1",
        target: "lib/libz.so.1",
        fileSha256: "df5e95e3ea1ffb8f2e0dcebfc43a6c0824b6aebec11752ad8f8764123e24f8a6",
        fileBytes: 74056,
      },
      {
        name: "libandroid-shmem",
        file: "libandroid-shmem_0.7_aarch64.deb",
        path: "pool/main/liba/libandroid-shmem/libandroid-shmem_0.7_aarch64.deb",
        sha256: "0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6",
        bytes: 7216,
        member: "data/data/com.termux/files/usr/lib/libandroid-shmem.so",
        target: "lib/libandroid-shmem.so",
        fileSha256: "84475798e07c8174dbbfaec70a827fdb02f19ffa69a589380c13e7507fd0e731",
        fileBytes: 14432,
      },
      {
        name: "ca-certificates-java",
        file: "ca-certificates-java_1:2026.12.03_all.deb",
        path: "pool/main/c/ca-certificates-java/ca-certificates-java_1:2026.12.03_all.deb",
        sha256: "a9573b7fe917f79f8e53ee7c0d92452d831fd1e6929f7adec396f5ec8b676957",
        bytes: 89292,
        member: "data/data/com.termux/files/usr/etc/tls/certs/java/cacerts",
        target: "lib/security/cacerts",
        fileSha256: "37265710555fa610af80b61e0c85db35ecb8dad8edfb685dd8f39ac7bb381b0d",
        fileBytes: 130503,
      },
    ],
    // 按实测速度从快到慢排（2026-12-09 实测：阿里云 3.9MB/s、南大 1.9、清华 1.1、北外 0.9、中科大 0.9；
    // Termux 官方只有约 30KB/s，放最后兜底）。慢源会被自动跳过（见 DOWNLOAD_STALL_MS / DOWNLOAD_MIN_BYTES_PER_SEC）。
    // 腾讯云的 Termux 镜像版本是 17.0.19（旧版），不能用于这里钉死的 17.0.21.1，所以不放进来。
    sources: [
      { base: TERMUX_ALIYUN, url: `${TERMUX_ALIYUN}pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb`, note: "阿里云镜像（实测最快）" },
      { base: TERMUX_NJU, url: `${TERMUX_NJU}pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb`, note: "南京大学镜像" },
      { base: TERMUX_TUNA, url: `${TERMUX_TUNA}pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb`, note: "清华 TUNA 镜像" },
      { base: TERMUX_BFSU, url: `${TERMUX_BFSU}pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb`, note: "北外 BFSU 镜像" },
      { base: TERMUX_USTC, url: `${TERMUX_USTC}pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb`, note: "中科大 USTC 镜像" },
      { base: TERMUX_DEBS, url: `${TERMUX_DEBS}pool/main/o/openjdk-17/openjdk-17_17.0.21.1_aarch64.deb`, note: "Termux 官方（慢，兜底）" },
    ],
    // 1.6.5 起 JDK 多带的文件。老项目（1.6.4 装的）缺了就只补这几个文件——大小和 sha256 从包里的真实文件算出来，
    // 补之前、补进去之后都核对；对不上就不补（宁可报错，也不往 JDK 里放一个来路不明的库）。
    repairFiles: [
      { ...INSTRUMENT, why: "Gradle 的构建 JVM 起步就要加载它（instrument 代理）" },
      { ...JDWP, why: "受控 JDB 的目标 JVM 需要 JDWP 代理；JDI 与 libdt_socket 已在原包中" },
    ],
  },
  {
    // 安卓 SDK 骨架（1.6.5）：不下载，按固定模板当场拼（附录 B）。安卓插件开工前只「点名」，所以大部分是空占位。
    // android.jar 是指向安装包的链接（27MB，不重复占空间），真的文件只有 core-lambda-stubs.jar 和
    // core-for-system-modules.jar（随安装包带，路径和校验值见下面的 bundled）。版本号变了就要重拼。
    id: "android-sdk",
    label: "安卓 SDK 骨架",
    version: "2026.12.11",
    kind: "sdk-skeleton",
    layout: {
      platform: { api: 35, release: "15", revision: "2" },
      // 安卓插件不同版本找的 build-tools 目录名不一样：8.7 找 34.0.0、8.8–8.13 找 35.0.0、9.x 找 36.0.0。
      buildTools: ["34.0.0", "35.0.0", "36.0.0"],
      // 每个 build-tools 目录里只要「在」就行的空占位（appendix 的坑 3：aapt2 这个占位也不能少）。
      placeholders: ["aapt", "aidl", "dexdump", "zipalign", "split-select", "aapt2"],
    },
    bytesHint: "约 1.5 MB（android.jar 链接到安装包里的那份，不另占空间）",
    bundled: [
      { name: "core-lambda-stubs.jar", where: "build-tools", bytes: 17103, sha256: "2feb8df434cae3218ed9ffe9bae01ddec101d1dc5e12824c4209f61e283e0d3d" },
      { name: "core-for-system-modules.jar", where: "platform", bytes: 1450603, sha256: "4279b723c69c851cea46a36d75ffd294649ec041176c0b786bafe62d1d1af1a6" },
    ],
    // 从安装包当场拼，没有下载来源（--url / --source 对它不适用）。
    sources: [],
  },
  {
    id: "kotlin",
    label: "Kotlin 编译器",
    version: "2.5.0",
    file: "kotlin-compiler-2.5.0.zip",
    sha256: "eed3e0c994d7588d27f74e80c5623a97118006d78ed2c5bb756af97903815a27",
    bytes: 91490731,
    strip: 1,
    bytesHint: "约 87 MB",
    sources: [{ url: "https://github.com/JetBrains/kotlin/releases/download/v2.5.0/kotlin-compiler-2.5.0.zip", note: "JetBrains 官方发行包" }],
  },
  {
    id: "gradle",
    label: "Gradle",
    version: "9.9.3",
    file: "gradle-9.9.3-bin.zip",
    sha256: "4f2135b741f272acc88c168a52202a0a63fceee0cd61ee753da79694cd2b1e4b",
    bytes: 134970743,
    strip: 1,
    bytesHint: "约 129 MB",
    sources: [
      { url: "https://mirrors.cloud.tencent.com/gradle/gradle-9.9.3-bin.zip", note: "腾讯云镜像" },
      { url: "https://services.gradle.org/distributions/gradle-9.9.3-bin.zip", note: "Gradle 官方" },
    ],
  },
  // 项目级 Python 包组（1.6.1，用户定的：和 JDK 一个方案）：清单里每个分段一个包，id 就是包名 / 目录名
  // （py-data = matplotlib 那一组，py-pdf = pypdf）。没有顶层 file / sha256：身份是每个 wheel 的 sha256
  // （ensureDep 按 kind 分开判）。
  ...Object.entries(PY_WHEELS).map(([id, group]) => wheelDep(id, group)),
];

const MARKER = ".zcode-dep.json";
/** 解压时的上限：再大的包就不是这几个工具了（防解压炸弹）。 */
const LIMITS = { entries: 60_000, fileBytes: 512 * 1024 * 1024, totalBytes: 2 * 1024 * 1024 * 1024 };
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
/** 进度多久报一次（写到标准错误，模型和用户都看得到）。 */
const PROGRESS_STEP = 8 * 1024 * 1024;
/** 卡住 / 太慢的判断（用户 2026-12-09 加的：慢源自动换下一个）。 */
const DEFAULT_STALL_MS = 15_000;
const DEFAULT_MIN_BYTES_PER_SEC = 50 * 1024;
/** 测速时每个源最多等多久（只取 128KB）。 */
const SPEEDTEST_TIMEOUT_MS = 8_000;
/** 分段并发下载（2026-12-10 加）：单源太慢、没源可换时沿同一个地址分段一起下。 */
const DEFAULT_SEGMENTS = 16;
const DEFAULT_RANGE_RETRIES = 5;
const RANGE_RETRY_DELAY_MS = 500;
/** 每段自己的「卡住」判定：60 秒没有新数据就重试这一段（分段下载不再套 50 KB/s 的单连接门限）。 */
const RANGE_STALL_MS = 60_000;
/** 问大小（HEAD / Range: 0-0）最多等多久。 */
const PROBE_TIMEOUT_MS = 10_000;

export function depById(id) {
  return DEPS.find((item) => item.id === id) ?? null;
}

/**
 * 当前项目的依赖目录：和 zc_project_cache 同一个算法（项目根目录归一化后取 sha256 前 16 位）。
 * [root] 一般来自 ZCODE_PROJECT_DIR；/data/user/0 与 /data/data 是同一处，统一成 /data/data。
 */
export function depsRoot({ home = homedir(), env = process.env, cwd = process.cwd() } = {}) {
  const root = normalizeProjectRoot(String(env.ZCODE_PROJECT_DIR || cwd));
  const name = createHash("sha256").update(root).digest("hex").slice(0, 16);
  return join(home, ".zcode", "projects", name, "deps");
}

/** 某个包装在哪：…/deps/<包名>/。里面一个 MARKER 文件记着版本和校验值。 */
export function depDir(id, options) {
  return join(depsRoot(options), id);
}

/** 读某本书（包）的登记：没装返回 null；装了一半（没有登记文件）也当没装。 */
export function readMarker(dir) {
  const file = join(dir, MARKER);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** 把路径打印给人看时用：家目录换成 ~。 */
function short(path, home) {
  return home && path.startsWith(home + "/") ? "~/" + path.slice(home.length + 1) : path;
}

async function sha256AndSize(file) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest("hex"), bytes };
}

/**
 * 从一个来源下载到 [target]：边下边算 sha256。失败抛错（消息里有来源和原因）。
 *
 * 慢源自动放弃（用户 2026-12-09 定）：连续 [stallMs] 没有新数据，或者窗口内的平均速度低于
 * [minBytesPerSec]，就中止这个来源、让调用方换下一个。阈值可以用环境变量
 * ZCODE_DEP_STALL_MS / ZCODE_DEP_MIN_BYTES_PER_SEC 调（测试里调小，不真等 15 秒）。
 * 返回 { sha256, bytes }。
 */
async function download(url, target, { log, fetchImpl = fetch, step = PROGRESS_STEP, stallMs = DEFAULT_STALL_MS, minBytesPerSec = DEFAULT_MIN_BYTES_PER_SEC } = {}) {
  let response;
  const controller = new AbortController();
  let bytes = 0;
  let lastDataAt = Date.now();
  let windowStart = Date.now();
  let windowBytes = 0;
  let stalled = null;
  const stop = (reason) => {
    if (!stalled) {
      stalled = reason;
      controller.abort();
    }
  };
  // 「太慢/卡住」要能被调用方认出来（单源时它决定要不要改成分段并发），所以单独标一个 slow。
  const slowError = (reason) => {
    const error = new Error(reason);
    error.slow = true;
    return error;
  };
  const tickMs = Math.max(50, Math.min(1000, Math.floor(stallMs / 3)));
  const ticker = setInterval(() => {
    const now = Date.now();
    if (now - lastDataAt >= stallMs) {
      stop(`卡住：${Math.round((now - lastDataAt) / 1000)} 秒没有新数据`);
      return;
    }
    if (now - windowStart >= stallMs) {
      const seconds = (now - windowStart) / 1000;
      const speed = (bytes - windowBytes) / seconds;
      if (speed < minBytesPerSec) {
        stop(`太慢：最近 ${seconds.toFixed(1)} 秒平均 ${(speed / 1024).toFixed(1)} KB/s（低于 ${(minBytesPerSec / 1024).toFixed(0)} KB/s）`);
        return;
      }
      windowStart = now;
      windowBytes = bytes;
    }
  }, tickMs);
  const deadline = setTimeout(() => stop(`超过 ${Math.round(DOWNLOAD_TIMEOUT_MS / 60000)} 分钟还没下完`), DOWNLOAD_TIMEOUT_MS);
  ticker.unref?.();
  deadline.unref?.();
  try {
    try {
      response = await fetchImpl(url, { redirect: "follow", signal: controller.signal });
    } catch (error) {
      if (stalled) throw slowError(stalled);
      throw new Error(error && error.message ? error.message : String(error));
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const total = Number(response.headers.get("content-length")) || 0;
    const body = response.body;
    if (!body) throw new Error("服务器没有返回内容");
    const hash = createHash("sha256");
    const fd = openSync(target, "w");
    let next = step;
    try {
      try {
        for await (const chunk of body) {
          hash.update(chunk);
          writeSync(fd, chunk);
          bytes += chunk.length;
          lastDataAt = Date.now();
          if (bytes >= next) {
            next += step;
            log(`已下载 ${(bytes / 1048576).toFixed(1)}${total ? ` / ${(total / 1048576).toFixed(1)}` : ""} MB`);
          }
          if (stalled) break;
        }
      } catch (error) {
        // 中止时底层抛的是 AbortError；这里换成「太慢/卡住」的原因，模型才知道为什么换源。
        if (stalled) throw slowError(stalled);
        throw error;
      }
    } finally {
      closeSync(fd);
    }
    if (stalled) throw slowError(stalled);
    return { sha256: hash.digest("hex"), bytes };
  } finally {
    clearInterval(ticker);
    clearTimeout(deadline);
  }
}

/** 环境变量里的阈值；非正数或不合法就用默认值。 */
function threshold(env, name, fallback) {
  const value = Number(env && env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * 问服务器这个文件多大、支不支持按段下。先 HEAD；HEAD 不说支持 Range 时再发一个 `Range: bytes=0-0`
 * （有的服务器只在 GET 上认），从 `Content-Range: bytes 0-0/总长` 里拿总长。不支持就抛错（调用方会把
 * 原来的「太慢/卡住」原因和这条一起报出来）。
 */
async function contentLength(url, { fetchImpl = fetch } = {}) {
  const headController = new AbortController();
  const headTimer = setTimeout(() => headController.abort(), PROBE_TIMEOUT_MS);
  headTimer.unref?.();
  try {
    const head = await fetchImpl(url, { method: "HEAD", redirect: "follow", signal: headController.signal });
    if (head.ok) {
      const length = Number(head.headers.get("content-length")) || 0;
      const ranges = /bytes/i.test(head.headers.get("accept-ranges") || "");
      if (length > 0 && ranges) return length;
    }
  } catch {
    // HEAD 不可用（有的服务器直接 405 / 断连接）：下面用 Range 再问一次。
  } finally {
    clearTimeout(headTimer);
  }
  const probeController = new AbortController();
  const probeTimer = setTimeout(() => probeController.abort(), PROBE_TIMEOUT_MS);
  probeTimer.unref?.();
  try {
    const response = await fetchImpl(url, { headers: { Range: "bytes=0-0" }, redirect: "follow", signal: probeController.signal });
    const match = /\/(\d+)\s*$/.exec(response.headers.get("content-range") || "");
    await response.body?.cancel?.().catch?.(() => {});
    if (response.status === 206 && match) return Number(match[1]);
    throw new Error(`服务器不支持分段下载（Accept-Ranges: bytes 没有，HTTP ${response.status}）`);
  } catch (error) {
    throw new Error(`拿不到文件大小，没法分段：${error && error.message ? error.message : error}`);
  } finally {
    clearTimeout(probeTimer);
  }
}

/**
 * 下其中一段：`Range: bytes=start-end` 写到 [part]，要求正好 [want] 字节。失败重试 [retries] 次，
 * 每次卡住 [stallMs] 没新数据就中止这一段（不套单连接的速度门限——本来就是慢源才走到这里）。
 * [signal] 是整组的中止信号：别的段失败了，这一段的 fetch 也跟着停。
 */
async function downloadSegment(url, part, { start, end, want, index, count, fetchImpl = fetch, retries = DEFAULT_RANGE_RETRIES, stallMs = RANGE_STALL_MS, signal = null }) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let lastDataAt = Date.now();
    let bytes = 0;
    let stalled = null;
    const tickMs = Math.max(50, Math.min(1000, Math.floor(stallMs / 3)));
    const ticker = setInterval(() => {
      if (!stalled && Date.now() - lastDataAt >= stallMs) {
        stalled = `${Math.round(stallMs / 1000)} 秒没有新数据`;
        controller.abort();
      }
    }, tickMs);
    ticker.unref?.();
    let fd = null;
    try {
      const response = await fetchImpl(url, { headers: { Range: `bytes=${start}-${end}` }, redirect: "follow", signal: combined });
      if (response.status !== 206) throw new Error(`服务器没有按段返回（HTTP ${response.status}）`);
      const body = response.body;
      if (!body) throw new Error("服务器没有返回内容");
      fd = openSync(part, "w");
      for await (const chunk of body) {
        writeSync(fd, chunk);
        bytes += chunk.length;
        lastDataAt = Date.now();
        if (bytes > want) throw new Error(`这一段返回的字节比要的多（${bytes} > ${want}）`);
      }
      if (bytes !== want) throw new Error(`这一段只下到 ${bytes} 字节（要 ${want} 字节）`);
      return;
    } catch (error) {
      lastError = stalled ? new Error(`卡住：${stalled}`) : error;
      // 整组被别的段取消了：不用再重试，直接失败。
      if (signal && signal.aborted) break;
    } finally {
      clearInterval(ticker);
      if (fd !== null) closeSync(fd);
    }
    if (attempt < retries) await new Promise((done) => setTimeout(done, RANGE_RETRY_DELAY_MS));
  }
  const why = lastError && lastError.message ? lastError.message : String(lastError);
  throw new Error(`第 ${index}/${count} 段（bytes=${start}-${end}）重试 ${retries} 次都没下来：${why}`);
}

/**
 * 分段并发下载同一个地址（用户 2026-12-10 定）：Chaquopy 的 wheel 只有单源、单连接 10–14 KB/s，
 * 但服务器支持 Range；分成 16 段一起下几乎是线性的（tools/fetch-wheel.sh 下 numpy 时就是这么下的，
 * 这里是纯 Node 的实现，不依赖 curl）。
 *
 * 下完把各段按顺序拼起来，边拼边算 sha256；调用方照常按清单校验整个文件（哈希 + 大小）。
 * 任一段失败就删掉所有中间文件、整组失败（不装半个）。
 * 返回 { sha256, bytes }。
 */
async function rangedDownload(url, target, { log, fetchImpl = fetch, segments = DEFAULT_SEGMENTS, rangeRetries = DEFAULT_RANGE_RETRIES } = {}) {
  const total = await contentLength(url, { fetchImpl });
  const count = Math.max(2, Math.min(64, Math.floor(segments) || DEFAULT_SEGMENTS));
  const chunk = Math.ceil(total / count);
  log(`改成 ${count} 段并发下载同一个地址（共 ${(total / 1048576).toFixed(1)} MB）…`);
  const controller = new AbortController();
  const parts = [];
  const tasks = [];
  let rootFailure = null;
  for (let index = 0; index < count; index += 1) {
    const start = index * chunk;
    const end = Math.min(total - 1, start + chunk - 1);
    if (start > end) break;
    // 段号补零：拼接时按数组顺序来，但文件名也一眼看得出顺序（part010 排在 part002 后面）。
    const part = `${target}.part${String(index).padStart(3, "0")}`;
    parts.push(part);
    tasks.push(
      downloadSegment(url, part, {
        start, end, want: end - start + 1, index: index + 1, count,
        fetchImpl, retries: rangeRetries, signal: controller.signal,
      }).catch((error) => {
        // 记下第一个真正的失败（它触发其他段中止；被中止的段报的是次生错误，不用它当原因）。
        if (!rootFailure) {
          rootFailure = error;
          controller.abort();
        }
        throw error;
      }),
    );
  }
  try {
    // allSettled：一段失败时先让其他段停下来，再统一报错（不然清理中间文件会和它们写盘抢）。
    const settled = await Promise.allSettled(tasks);
    if (rootFailure) throw rootFailure;
    const failed = settled.find((item) => item.status === "rejected");
    if (failed) throw failed.reason;
    const hash = createHash("sha256");
    let bytes = 0;
    const fd = openSync(target, "w");
    try {
      for (const part of parts) {
        for await (const chunk2 of createReadStream(part)) {
          hash.update(chunk2);
          writeSync(fd, chunk2);
          bytes += chunk2.length;
        }
      }
    } finally {
      closeSync(fd);
    }
    if (bytes !== total) throw new Error(`拼起来的文件是 ${bytes} 字节，不是 ${total} 字节`);
    log(`分段下载完成：${bytes} 字节`);
    return { sha256: hash.digest("hex"), bytes };
  } finally {
    for (const part of parts) rmSync(part, { force: true });
  }
}

/** 先按普通单连接下；失败原因是「太慢/卡住」且没关掉分段时，沿同一个地址分段重下。 */
async function downloadBest(url, target, options) {
  try {
    return await download(url, target, options);
  } catch (error) {
    if (!error.slow || options.ranged === false) throw error;
    options.log?.(`${error.message}；没有别的源可换，改用分段并发重下同一个地址…`);
    return rangedDownload(url, target, options);
  }
}

/** 从一个 URL 推出「同一个仓库的根」：Termux 的 pool 布局从 /pool/main/ 往前切；其它按目录切。 */
export function repoBaseFromUrl(url, dep = {}) {
  const parsed = new URL(url);
  const marker = "/pool/main/";
  const index = parsed.pathname.indexOf(marker);
  if (index >= 0) return `${parsed.origin}${parsed.pathname.slice(0, index + 1)}`;
  const directory = parsed.pathname.replace(/[^/]*$/, "");
  return `${parsed.origin}${directory || "/"}`;
}

/** 清单里的一个来源 → { main（主包地址）, base（同一个仓库的根） }。 */
function sourceTargets(dep, source) {
  return { main: source.url, base: source.base || repoBaseFromUrl(source.url, dep) };
}

/** --url 可以给主包的完整地址，也可以给一个仓库根（以 / 结尾）。 */
function explicitTargets(dep, raw) {
  const parsed = new URL(raw);
  if (parsed.pathname.endsWith("/")) {
    const base = parsed.href;
    return { main: new URL(dep.path || dep.file, base).href, base, explicit: true };
  }
  return { main: parsed.href, base: repoBaseFromUrl(parsed.href, dep), explicit: true };
}

// ── zip：只认「标准 zip」，够用就行（JDK 的包是我们自己打的；Kotlin、Gradle 是官方的）──────────
// 不引第三方库（和文档读取那边同一个原则：随引擎包走的东西越少越好）。

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** 读中央目录。大小以中央目录为准（有的包本地文件头里写的是 0）。 */
export function readZipEntries(buffer) {
  let eocd = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 65535); at -= 1) {
    if (buffer.readUInt32LE(at) === EOCD_SIGNATURE) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 zip 文件（找不到结尾目录）");
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || centralOffset === 0xffffffff) throw new Error("这个 zip 用了 zip64 格式，这里不支持");
  if (count > LIMITS.entries) throw new Error(`zip 里有 ${count} 个条目，超过上限 ${LIMITS.entries}`);
  const entries = [];
  let at = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error(`zip 的中央目录坏了（第 ${index + 1} 项）`);
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const expectedCrc = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const external = buffer.readUInt32LE(at + 38);
    const localOffset = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw new Error(`zip 里「${name}」的本地文件头找不到`);
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    entries.push({ name, flags, method, expectedCrc, compressedSize, size, external, dataStart });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** zip 条目的名字 → 解压后的相对路径。目录条目和被 strip 去掉的顶层文件返回 null（不产生文件）；不合法的名字抛错。 */
export function entryPath(name, strip) {
  if (name.includes("\\") || name.includes("\0")) throw new Error(`zip 里有不合法的文件名：${JSON.stringify(name)}`);
  if (name.startsWith("/")) throw new Error(`zip 里有绝对路径：${name}`);
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error(`zip 里有「..」：${name}`);
  if (name.endsWith("/")) return null;
  const kept = parts.slice(strip);
  return kept.length === 0 ? null : kept.join("/");
}

/**
 * 把 zip 解到 [destDir]：边解边核对 CRC；符号链接照建（目标不许跑出解压目录）；文件权限不保留
 * （安卓本来也不让执行数据目录里的文件）。[skip] 给 wheel 用：`.data/scripts/` 里的东西不落地。
 * 返回 { files, bytes }。
 */
export function extractZip(buffer, destDir, { strip = 0, log = () => {}, skip = () => false } = {}) {
  const entries = readZipEntries(buffer);
  let files = 0;
  let bytes = 0;
  let reported = 0;
  const made = new Set();
  const mkdirOnce = (dir) => {
    if (made.has(dir)) return;
    mkdirSync(dir, { recursive: true });
    made.add(dir);
  };
  for (const entry of entries) {
    const relative = entryPath(entry.name, strip);
    if (relative === null || skip(relative)) continue;
    const target = join(destDir, relative);
    // 目标必须真的落在解压目录里（符号链接的名、去掉 strip 之后的路径，都不能把它带出去）。
    const real = resolve(target);
    if (real !== destDir && !real.startsWith(destDir + "/")) throw new Error(`zip 条目跑出了目录：${entry.name}`);
    mkdirOnce(dirname(target));
    const data = buffer.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
    const unixMode = (entry.external >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      // 符号链接：数据就是目标路径。只许指向解压目录里面的相对路径。
      const linkTo = inflate(entry, data).toString("utf8");
      if (linkTo.startsWith("/") || linkTo.split("/").includes("..")) throw new Error(`zip 里的符号链接指向别处：${entry.name} → ${linkTo}`);
      rmSync(target, { force: true });
      symlinkSync(linkTo, target);
      files += 1; // 链接也是一个落盘的条目，算进「N 个文件」里；它的字节不算（不是文件内容）。
      continue;
    }
    const content = inflate(entry, data);
    if (content.length !== entry.size) throw new Error(`zip 里「${entry.name}」的大小不对（目录写 ${entry.size}，实际 ${content.length}）`);
    if (entry.expectedCrc !== crc32(content)) throw new Error(`zip 里「${entry.name}」校验不过（CRC）`);
    writeFileSync(target, content);
    files += 1;
    bytes += content.length;
    if (bytes > LIMITS.totalBytes) throw new Error(`解压出来超过 ${LIMITS.totalBytes / 1048576} MB，不对劲`);
    if (files - reported >= 2000) {
      reported = files;
      log(`已解压 ${files} 个文件…`);
    }
  }
  return { files, bytes };
}

function inflate(entry, data) {
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    if (entry.size > LIMITS.fileBytes) throw new Error(`zip 里「${entry.name}」解压后会超过 ${LIMITS.fileBytes / 1048576} MB`);
    return inflateRawSync(data);
  }
  throw new Error(`zip 里「${entry.name}」用了不支持的压缩方式（${entry.method}）`);
}

/** 转换 JDK 用的 16KB 对齐 libandroid-spawn.so：App 里在 ZCODE_NATIVE_DIR，开发机上在 android/prebuilts。 */
function findSpawnLibrary(env) {
  const prebuilt = fileURLToPath(new URL("../android/prebuilts/jniLibs/arm64-v8a/libzcspawn.so", import.meta.url));
  const candidates = [];
  if (env && env.ZCODE_NATIVE_DIR) candidates.push(join(env.ZCODE_NATIVE_DIR, "libzcspawn.so"));
  candidates.push(prebuilt);
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    throw new Error(
      `转换 JDK 需要随安装包带的 libandroid-spawn.so（16KB 对齐的重新编译版），但这两个地方都没有：\n` +
        candidates.map((path) => `  - ${path}`).join("\n") +
        `\n这是 App 的问题，不是你的操作问题：安装包里少了 libzcspawn.so。`,
    );
  }
  return found;
}

// ── 安卓 SDK 骨架（1.6.5）：不下载，按模板当场拼 ─────────────────────────────

/** 安装包里的构建工具目录：App 里是 files/build-tools/<版本>；开发机上退回仓库里的 android/prebuilts/build-tools。 */
export function findBuildToolsDir(env) {
  const prebuilt = fileURLToPath(new URL("../android/prebuilts/build-tools", import.meta.url));
  const candidates = [];
  if (env && env.ZCODE_BUILD_TOOLS_DIR) candidates.push(env.ZCODE_BUILD_TOOLS_DIR);
  candidates.push(prebuilt);
  const found = candidates.find((dir) => existsSync(join(dir, "jars", "android.jar")));
  if (!found) {
    throw new Error(
      `拼安卓 SDK 骨架要用安装包里的构建工具（jars/android.jar），但这两个地方都没有：\n` +
        candidates.map((path) => `  - ${path}`).join("\n") +
        `\n这是 App 的问题，不是你的操作问题：安装包里的工具没装好，重启一次涂鸦zcode 试试。`,
    );
  }
  return found;
}

/** aapt2 本体：App 里在 ZCODE_NATIVE_DIR，开发机上在 android/prebuilts/jniLibs/arm64-v8a。 */
export function findAapt2(env) {
  const prebuilt = fileURLToPath(new URL("../android/prebuilts/jniLibs/arm64-v8a/libaapt2.so", import.meta.url));
  const candidates = [];
  if (env && env.ZCODE_NATIVE_DIR) candidates.push(join(env.ZCODE_NATIVE_DIR, "libaapt2.so"));
  candidates.push(prebuilt);
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    throw new Error(
      `拼安卓 SDK 骨架要用安装包里的 aapt2（libaapt2.so），但这两个地方都没有：\n` +
        candidates.map((path) => `  - ${path}`).join("\n") +
        `\n这是 App 的问题，不是你的操作问题：安装包里少了 aapt2，重启一次涂鸦zcode 试试。`,
    );
  }
  return found;
}

/** 骨架布局的指纹：清单里的布局变了（换接口版本、加 build-tools 目录）就要重拼，不用改版本号。 */
export function sdkLayoutId(layout) {
  return `android-${layout.platform.api}|${layout.buildTools.join(",")}|${layout.placeholders.join(",")}`;
}

/** 骨架里那两个指向安装包的链接：相对路径 → 绝对目标。覆盖安装后目标会变，所以每次 ensure 都要核对。 */
export function sdkLinkTargets(dep, env = process.env) {
  return {
    // 安卓插件要求可执行文件的名字正好叫 aapt2（名字不对会报 Custom AAPT2 location does not point to an AAPT2 executable）。
    aapt2: findAapt2(env),
    // android.jar 27MB：链接到安装包里的那一份，一个项目一份也不额外占空间。
    [`platforms/android-${dep.layout.platform.api}/android.jar`]: join(findBuildToolsDir(env), "jars", "android.jar"),
  };
}

/** 把一个真文件从安装包拷进骨架，拷之前核对大小和 sha256（安装包里的东西也不盲信）。 */
function copyBundledFile(buildToolsDir, file, target, log) {
  const source = join(buildToolsDir, file.name);
  if (!existsSync(source)) throw new Error(`安装包里少了 ${file.name}（${source}）：这是 App 的问题，重启/重装涂鸦zcode 再试。`);
  const size = statSync(source).size;
  const sha256 = fileSha256Sync(source);
  if (size !== file.bytes || sha256 !== file.sha256) {
    throw new Error(
      `安装包里的 ${file.name} 和清单对不上（拿到 ${size} 字节，sha256 ${sha256}；清单是 ${file.bytes} 字节，${file.sha256}）：` +
        `这是 App 的问题，重装一次涂鸦zcode 再试。`,
    );
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  log(`    ${file.name}：${size} 字节（核对过 sha256）`);
}

function measureTree(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        files += 1;
        // 符号链接只算链接自己的长度，不算目标（android.jar 27MB 不重复计进这个项目）。
        bytes += lstatSync(path).size;
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

/**
 * 按附录 B 把最小 SDK 目录拼到 [stageDir]：
 *   platforms/android-35  android.jar（链接）、build.prop、source.properties、core-for-system-modules.jar
 *   build-tools/34、35、36  source.properties、core-lambda-stubs.jar（真文件）、其余空占位
 *   根下的 aapt2            指向安装库目录 libaapt2.so 的链接（gradle 用它当 aapt2FromMavenOverride）
 * 返回 { files, bytes, links }。
 */
export function buildSdkSkeleton({ dep, stageDir, env = process.env, log = () => {} }) {
  const layout = dep.layout;
  const buildToolsDir = findBuildToolsDir(env);
  const platform = `platforms/android-${layout.platform.api}`;
  mkdirSync(join(stageDir, platform), { recursive: true });
  // build.prop 三行就够：安卓插件按 ro.build.version.sdk 认这个平台（少了它会报 Build properties not found）。
  writeFileSync(
    join(stageDir, platform, "build.prop"),
    [`ro.build.version.sdk=${layout.platform.api}`, "ro.build.version.codename=REL", `ro.build.version.release=${layout.platform.release}`, ""].join("\n"),
  );
  writeFileSync(
    join(stageDir, platform, "source.properties"),
    [
      `Pkg.Desc=Android SDK Platform ${layout.platform.release}`,
      `Pkg.Revision=${layout.platform.revision}`,
      `Platform.Version=${layout.platform.release}`,
      `AndroidVersion.ApiLevel=${layout.platform.api}`,
      "AndroidVersion.IsBaseSdk=true",
      "Platform.MinToolsRev=22",
      "",
    ].join("\n"),
  );

  const bundled = new Map(dep.bundled.map((file) => [file.name, file]));
  const coreLambda = bundled.get("core-lambda-stubs.jar");
  const coreModules = bundled.get("core-for-system-modules.jar");
  if (!coreLambda || !coreModules) throw new Error("SDK 骨架的清单里少了随包带的文件（这是 App 的问题）");
  // core-for-system-modules.jar：目标是 Java 9 以上的工程会读它，1.4MB，随安装包带（已定）。
  copyBundledFile(buildToolsDir, coreModules, join(stageDir, platform, "core-for-system-modules.jar"), log);

  for (const version of layout.buildTools) {
    const dir = join(stageDir, "build-tools", version);
    mkdirSync(dir, { recursive: true });
    // Pkg.Revision 必须和目录名一致：安卓插件按它认版本。
    writeFileSync(join(dir, "source.properties"), `Pkg.UserSrc=false\nPkg.Revision=${version}\n`);
    // 真的要读的那个：生成脱糖代码那一步会读，空文件会在那一步报错。
    copyBundledFile(buildToolsDir, coreLambda, join(dir, "core-lambda-stubs.jar"), log);
    // 其余只要「在」：安卓插件对它们只做文件存在检查（见附录 C）。
    for (const name of layout.placeholders) writeFileSync(join(dir, name), "");
  }

  const links = sdkLinkTargets(dep, env);
  for (const [relative, target] of Object.entries(links)) {
    const link = join(stageDir, relative);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link);
    log(`    ${relative} → ${target}`);
  }

  const { files, bytes } = measureTree(stageDir);
  return { files, bytes, links };
}

/** 核对并修好骨架里的链接（覆盖安装会换安装库目录，旧链接就断了）。返回这次修了几个。 */
export function refreshSdkLinks(dir, dep, { env = process.env, log = () => {} } = {}) {
  let fixed = 0;
  for (const [relative, target] of Object.entries(sdkLinkTargets(dep, env))) {
    if (!existsSync(target)) {
      throw new Error(
        `${dep.label}：安装包里的 ${target} 不见了（覆盖安装换了目录？）。重启一次涂鸦zcode 会自动重拼骨架；还不行就删掉这个项目的依赖重装。`,
      );
    }
    const link = join(dir, relative);
    let current = null;
    try {
      current = lstatSync(link);
    } catch {
      current = null;
    }
    if (current && current.isSymbolicLink() && readlinkSync(link) === target) continue;
    rmSync(link, { force: true });
    symlinkSync(target, link);
    fixed += 1;
    log(`${dep.label}：${relative} 重新指向 ${target}`);
  }
  return fixed;
}

// ── 老 JDK 的补文件（1.6.4 → 1.6.5：只补 lib/libinstrument.so，不重装）────────────────

/** 共用的小缓存：补下来的 43KB 文件存一份，别的老项目就不用再下 92MB 的整包。 */
function repairCacheDir(home) {
  return join(home, ".zcode-android", "deps-cache", "jdk-repair");
}

function repairCachePath(home, file) {
  return join(repairCacheDir(home), `${basename(file.target)}-${file.sha256.slice(0, 12)}`);
}

function matchesFile(path, file) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size !== file.bytes) return false;
    return fileSha256Sync(path) === file.sha256;
  } catch {
    return false;
  }
}

/** 这个包装的「补文件」清单里，哪些缺了或者内容和清单对不上。 */
export function missingRepairFiles(dep, dir) {
  return (dep.repairFiles || []).filter((file) => !matchesFile(join(dir, file.target), file));
}

/** 把 [from] 放进 JDK 的目标位置：先写旁边一个临时文件、核对过哈希再改名，写一半断了也不会留个坏文件。
 *
 * [from] 可能是两种：共用缓存里已经转换好的文件（哈希等于 file.sha256），或者刚从 .deb 里解出来的原文件
 * （哈希等于 memberSha256）——后一种要按转换流程把 RUNPATH 改掉（只改这一行，大小不变），改完再核一次。 */
function installRepairFile(from, target, file, log) {
  const raw = readFileSync(from);
  if (raw.length !== file.bytes) throw new Error(`补装的文件 ${file.target} 大小不对（${raw.length} 字节，清单是 ${file.bytes}），不装。`);
  const hash = createHash("sha256").update(raw).digest("hex");
  let data = raw;
  if (hash !== file.sha256) {
    if (!file.memberSha256 || hash !== file.memberSha256 || !file.runpath) {
      throw new Error(`补装的文件 ${file.target} 和清单对不上（sha256 ${hash}），不装。`);
    }
    data = patchRunpath(raw, file.runpath).data;
    const patched = createHash("sha256").update(data).digest("hex");
    if (data.length !== raw.length || patched !== file.sha256) {
      throw new Error(`补装的文件 ${file.target} 改完 RUNPATH 之后和清单对不上（sha256 ${patched}），不装。`);
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.zcode-new`;
  writeFileSync(temporary, data);
  if (!matchesFile(temporary, file)) {
    rmSync(temporary, { force: true });
    throw new Error(`补装的文件 ${file.target} 写进去之后和清单对不上，不装。`);
  }
  renameSync(temporary, target);
  log(`    补上 ${file.target}（${file.bytes} 字节，${file.why || "构建要用"}）`);
}

/** 记下这次补过什么（不动别的字段）：下次 ensure 一眼能看出是老项目补过的 JDK。 */
function recordRepair(dir, files, home) {
  const marker = readMarker(dir);
  if (!marker) return;
  marker.repaired = [
    ...(Array.isArray(marker.repaired) ? marker.repaired : []),
    ...files.map((file) => ({ target: file.target, sha256: file.sha256, at: new Date().toISOString() })),
  ];
  const temporary = join(dir, `${MARKER}.tmp`);
  writeFileSync(temporary, JSON.stringify(marker, null, 2));
  renameSync(temporary, join(dir, MARKER));
  // 顺手把补下来的文件存进共用缓存（失败不影响已经装好的 JDK）。
  try {
    mkdirSync(repairCacheDir(home), { recursive: true });
    for (const file of files) {
      const cached = repairCachePath(home, file);
      if (!matchesFile(cached, file)) copyFileSync(join(dir, file.target), cached);
    }
  } catch {
    // 缓存写不了就算了：下次补别的项目时再下整包。
  }
}

/**
 * 给已经装好的 JDK 补文件（1.6.4 装的 JDK 少 lib/libinstrument.so）：**不删、不动** JDK 里的其它文件。
 * 先看共用缓存里有没有（43KB）；没有就按清单里的来源下一个整包、只解出缺的那几个文件，再删掉整包。
 */
async function repairDependencyFiles({ dep, dir, missing, home, fetchImpl, log, options }) {
  log(`${dep.label} 缺 ${missing.map((file) => file.target).join("、")}（老版本装的 JDK 里没有它们）：只补这几个文件，不重装。`);
  const needDownload = [];
  for (const file of missing) {
    const path = repairCachePath(home, file);
    if (matchesFile(path, file)) {
      log(`    用之前存下的 ${basename(path)}（${file.bytes} 字节）`);
      installRepairFile(path, join(dir, file.target), file, log);
    } else {
      needDownload.push(file);
    }
  }
  if (needDownload.length > 0) {
    const work = join(dirname(dir), ".tmp", `repair-${process.pid}`);
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    try {
      const debPath = join(work, basename(dep.file));
      const failures = [];
      let got = null;
      for (const source of dep.sources) {
        try {
          log(`从 ${source.note} 下载 ${dep.label} 的整包（${dep.bytesHint}）——只为了解出 ${needDownload.map((file) => basename(file.target)).join("、")}…`);
          const info = await downloadBest(source.url, debPath, options);
          verifyExpected(dep, info, source.url);
          got = source.url;
          break;
        } catch (error) {
          const why = error && error.message ? error.message : String(error);
          failures.push(`${source.note ? `${source.note}：` : ""}${source.url}：${why}`);
          log(`这个来源不行：${why}`);
          rmSync(debPath, { force: true });
        }
      }
      if (!got) {
        throw new Error(
          `${dep.label} 缺文件要补，但整包没下下来。试过：\n${failures.map((line) => `  - ${line}`).join("\n")}\n` +
            `你可以自己找同一个文件（${dep.file}，sha256 ${dep.sha256}），然后：zc_dep_install ${dep.id} --source <文件路径>` +
            `（那会重装整个 JDK；现有的项目数据不受影响）。`,
        );
      }
      for (const file of needDownload) {
        extractDebMember(debPath, file.member, join(work, basename(file.target)), work);
        installRepairFile(join(work, basename(file.target)), join(dir, file.target), file, log);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  recordRepair(dir, missing, home);
  return { repaired: missing.map((file) => file.target), downloaded: needDownload.length };
}

/** 从同一个仓库下载依赖包（zlib / libandroid-shmem / cacerts），返回 [{ extra, path, url }]。 */
async function downloadExtras(dep, base, work, options) {
  const extras = [];
  for (const extra of dep.extra) {
    const url = new URL(extra.path, base).href;
    const target = join(work, `${dep.id}-${extra.name}-${basename(extra.file)}`);
    options.log(`从 ${url} 下载 ${extra.name}（${(extra.bytes / 1024).toFixed(0)} KB）…`);
    const info = await download(url, target, options);
    verifyExpected(extra, info, url, `${dep.label} 需要的 ${extra.name}`);
    extras.push({ extra, path: target, url });
  }
  return extras;
}

/** 下一个完整的主包 + 依赖包。任何一项失败都算这个来源不行。 */
/**
 * 先给每个源「探一下路」：只取开头 128KB，按实测速度排序，最快的排前面（用户 2026-12-09 要求：
 * 大模型/用户不用自己一个个试，程序自己挑快的）。探不到（404、超时）的放最后，仍会按顺序试。
 * 只探主包；依赖的小包跟着选中的那个源的仓库根走。ZCODE_DEP_SPEEDTEST=0 可以关掉。
 */
async function fastestFirst(candidates, options) {
  const { log, fetchImpl = fetch } = options;
  const probeBytes = 128 * 1024;
  const measured = await Promise.all(
    candidates.map(async (targets, index) => {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SPEEDTEST_TIMEOUT_MS);
      timer.unref?.();
      try {
        const response = await fetchImpl(targets.main, { redirect: "follow", headers: { Range: `bytes=0-${probeBytes - 1}` }, signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        let bytes = 0;
        if (response.body) {
          for await (const chunk of response.body) {
            bytes += chunk.length;
            if (bytes >= probeBytes) break;
          }
          await response.body.cancel?.().catch?.(() => {});
        }
        const seconds = Math.max(0.05, (Date.now() - started) / 1000);
        return { targets, index, bps: bytes / seconds, bytes, ok: true, error: null };
      } catch (error) {
        return { targets, index, bps: 0, bytes: 0, ok: false, error: error && error.message ? error.message : String(error) };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  for (const item of measured) {
    const name = new URL(item.targets.main).host;
    log(item.ok ? `测速：${name} ${(item.bps / 1024 / 1024).toFixed(2)} MB/s` : `测速：${name} 不可用（${item.error}）`);
  }
  return measured
    .slice()
    .sort((a, b) => (Number(b.ok) - Number(a.ok)) || (b.bps - a.bps) || (a.index - b.index))
    .map((item) => item.targets);
}

async function fetchPackageSet(dep, targets, work, options) {
  const { log } = options;
  log(`从 ${targets.main} 下载 ${dep.label} ${dep.version}（${dep.bytesHint}）…`);
  const main = join(work, `${dep.id}-main-${basename(new URL(targets.main).pathname)}`);
  // rangedFallback：这是「单源太慢 / 所有源都试过」之后的第二次尝试，直接分段下，不再拿慢速单连接试一遍。
  const info = options.rangedFallback ? await rangedDownload(targets.main, main, options) : await download(targets.main, main, options);
  verifyExpected(dep, info, targets.main);
  const extras = dep.kind === "termux-deb" ? await downloadExtras(dep, targets.base, work, options) : [];
  return { main, info, extras };
}

/**
 * python-wheels 的清单检查：它的身份是每个 wheel 的 sha256，不是顶层 sha256，所以这一套单独做。
 * 文件名 / 标签不对、哈希没填、没有来源，都按「App 的问题」报，不去下载。
 */
function checkWheelManifest(dep) {
  if (!Array.isArray(dep.wheels) || dep.wheels.length === 0) {
    throw new Error(`「${dep.label}」的 wheel 清单是空的，这个包现在装不了（这是 App 的问题，不是你的操作问题）。`);
  }
  for (const wheel of dep.wheels) {
    try {
      validateWheel(wheel);
    } catch (error) {
      throw new Error(`「${dep.label}」的清单有问题：${error.message}（这是 App 的问题，不是你的操作问题）`);
    }
    if (!/^[0-9a-f]{64}$/.test(wheel.sha256 || "")) {
      throw new Error(`「${dep.label}」里 ${wheel.file} 的 sha256 还没填对，这个包现在装不了（这是 App 的问题）。`);
    }
    if (!(wheel.bytes > 0)) throw new Error(`「${dep.label}」里 ${wheel.file} 的大小还没填，这个包现在装不了（这是 App 的问题）。`);
    // 随安装包带的 wheel（我们自己从源码重编的那几个，见 engine/python-libs/）：没有下载地址，从包里取。
    if (wheel.bundled !== undefined && typeof wheel.bundled !== "string") {
      throw new Error(`「${dep.label}」里 ${wheel.file} 的 bundled 写得不对，这个包现在装不了（这是 App 的问题）。`);
    }
    if (wheel.bundled === undefined && (!Array.isArray(wheel.sources) || wheel.sources.length === 0)) {
      throw new Error(`「${dep.label}」里 ${wheel.file} 没有来源，这个包现在装不了（这是 App 的问题）。`);
    }
  }
}

/** 登记文件算不算这个包的：单包看顶层 sha256；wheel 组看每个 wheel 的 file + sha256 都还在；骨架看布局。 */
function markerMatches(dep, marker) {
  if (!marker || marker.version !== dep.version) return false;
  if (dep.kind === "sdk-skeleton") return marker.layout === sdkLayoutId(dep.layout);
  if (dep.kind !== "python-wheels") return marker.sha256 === dep.sha256;
  const installed = Array.isArray(marker.wheels) ? marker.wheels : [];
  return installed.length === dep.wheels.length && dep.wheels.every((wheel) => installed.some((item) => item.file === wheel.file && item.sha256 === wheel.sha256));
}

/**
 * python-wheels 包的 --source（py-data / py-pdf）：可以给一个目录（按清单里的文件名找 wheel，找到几个用几个），
 * 也可以给单个 wheel（必须是清单里同名的那个文件）。找到的照样逐个校验；没找到的仍从清单里的来源下载——整组必须齐。
 */
function wheelOverrides(dep, file, home, log) {
  if (!existsSync(file)) throw new Error(`找不到你给的这个文件或目录：${file}`);
  const chosen = new Map();
  if (statSync(file).isDirectory()) {
    for (const wheel of dep.wheels) {
      const candidate = join(file, wheel.file);
      if (existsSync(candidate)) chosen.set(wheel.file, candidate);
    }
    if (chosen.size === 0) {
      throw new Error(`你给的目录里没有清单里的 wheel 文件：${file}\n清单里是：\n${dep.wheels.map((wheel) => `  - ${wheel.file}`).join("\n")}`);
    }
    log(`从本地目录 ${short(file, home)} 用 ${chosen.size}/${dep.wheels.length} 个 wheel，其余从清单里的来源下载`);
    return chosen;
  }
  const name = basename(file);
  if (!dep.wheels.some((wheel) => wheel.file === name)) {
    throw new Error(`「${name}」不是「${dep.label}」里的文件。清单里是：\n${dep.wheels.map((wheel) => `  - ${wheel.file}`).join("\n")}`);
  }
  log(`用本地文件 ${short(file, home)} 代替 ${name}，其余从清单里的来源下载`);
  chosen.set(name, file);
  return chosen;
}

/** 一个 wheel 按 sources 的顺序下载；每个来源拿到的文件都要过 sha256 + 大小。返回 { path, url }。 */
async function downloadWheel(dep, wheel, target, options) {
  if (wheel.bundled !== undefined) {
    // 随安装包带的 wheel（freetype、libxml2、libxslt 我们自己重编的 16KB 对齐版）：从引擎目录拷过来。
    // 这是为了绕开两件事：官方那几个是 4KB 对齐的（16KB 页的手机上用不了），而且改好了也没地方放（我们不往自己服务器上放依赖）。
    const source = join(import.meta.dirname, wheel.bundled);
    options.log(`从安装包里取 ${wheel.file}（${(wheel.bytes / 1024).toFixed(0)} KB）…`);
    try {
      copyFileSync(source, target);
      verifyExpected(wheel, { bytes: statSync(target).size, sha256: fileSha256Sync(target) }, source, `${wheel.name}（${wheel.file}）`);
      return { path: target, url: `bundled:${wheel.bundled}` };
    } catch (error) {
      rmSync(target, { force: true });
      throw new Error(`安装包里的 ${wheel.file} 有问题：${error && error.message ? error.message : error}（这是 App 的问题，不是你的操作问题）`);
    }
  }
  const failures = [];
  const slowSources = [];
  for (const source of wheel.sources) {
    try {
      options.log(`从 ${source.url} 下载 ${wheel.file}（${(wheel.bytes / 1024).toFixed(0)} KB）…`);
      // 只有一个源时，慢/卡住就直接分段（没有别的源可换）；多个源时先换下一个，全试完还不行再分段。
      const info = wheel.sources.length === 1 ? await downloadBest(source.url, target, options) : await download(source.url, target, options);
      verifyExpected(wheel, info, source.url, `${wheel.name}（${wheel.file}）`);
      return { path: target, url: source.url };
    } catch (error) {
      const why = error && error.message ? error.message : String(error);
      failures.push(`${source.note ? `${source.note}：` : ""}${source.url}：${why}`);
      options.log(`这个来源不行：${why}`);
      if (error.slow) slowSources.push(source);
      rmSync(target, { force: true });
    }
  }
  // 多个源都试过了：里面有过「太慢/卡住」的，沿第一个这样的地址分段再试一次。
  if (slowSources.length > 0 && options.ranged) {
    const source = slowSources[0];
    try {
      options.log(`所有来源都试过了；改用分段并发重下 ${source.url}…`);
      const info = await rangedDownload(source.url, target, options);
      verifyExpected(wheel, info, `${source.url}（分段并发）`, `${wheel.name}（${wheel.file}）`);
      return { path: target, url: source.url };
    } catch (error) {
      const why = error && error.message ? error.message : String(error);
      failures.push(`${source.url}（分段并发）：${why}`);
      options.log(`分段并发也不行：${why}`);
      rmSync(target, { force: true });
    }
  }
  throw new Error(
    `「${wheel.file}」没下下来（${(wheel.bytes / 1024).toFixed(0)} KB，sha256 ${wheel.sha256}）：\n` +
      failures.map((line) => `  - ${line}`).join("\n") +
      `\n这个文件可以自己找同一个放进一个目录，再运行：zc_dep_install ${dep.id} --source <目录>（其余文件仍会按清单下载）。`,
  );
}

/**
 * 在 <项目缓存> 里写 `project` 文件，记着这个缓存属于哪个项目根目录（和 zc_project_cache 的算法一样）。
 * 不写的话，「设置 → 项目管理」会把这个缓存列成「不在项目里时产生的」——zc_dep_install 直接起 node，
 * 不经过 zc_project_cache，所以这里补上。写不了不影响包本身，只说一声。
 */
function writeProjectFile({ home, env, cwd, log }) {
  const cache = dirname(depsRoot({ home, env, cwd }));
  const root = normalizeProjectRoot(String(env.ZCODE_PROJECT_DIR || cwd));
  const file = join(cache, "project");
  try {
    if (!existsSync(file) || readFileSync(file, "utf8").trim() !== root) writeFileSync(file, `${root}\n`);
  } catch (error) {
    log(`写不了 ${file}（${error.message}）：项目管理里可能认不出这个缓存属于哪个项目`);
  }
}

/** 收尾：写登记 → 原子改名 → 报一行。装到一半断了不会留下一个看着像装好了的目录。 */
function commitDep({ staging, dir, record, home, log, label, version, files, bytes }) {
  writeFileSync(join(staging, MARKER), JSON.stringify(record, null, 2));
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
  log(`${label} ${version} 已装到 ${short(dir, home)}（${files} 个文件，解压后 ${(bytes / 1048576).toFixed(0)} MB）`);
}

/**
 * 装（或确认）一个包。[source] 给了就不下载主包，从这个本地文件装；[url] 给了就只从这个地址下。
 * 返回 { dir, installed: boolean, from, dep }。出错抛错，消息是给模型看的中文，里面带「下一步能做什么」。
 */
export async function ensureDep({ id, source, url, home = homedir(), env = process.env, cwd = process.cwd(), log = () => {}, fetchImpl = fetch, force = false, onlyIfInstalled = false }) {
  const dep = depById(id);
  if (!dep) throw new Error(`没有叫「${id}」的包。有的：${DEPS.map((item) => item.id).join(" / ")}`);
  const options = {
    log,
    fetchImpl,
    speedTest: env.ZCODE_DEP_SPEEDTEST !== "0",
    stallMs: threshold(env, "ZCODE_DEP_STALL_MS", DEFAULT_STALL_MS),
    minBytesPerSec: threshold(env, "ZCODE_DEP_MIN_BYTES_PER_SEC", DEFAULT_MIN_BYTES_PER_SEC),
    // 单源太慢时的第二次尝试：分段并发下同一个地址。ZCODE_DEP_RANGED=0 关掉；ZCODE_DEP_SEGMENTS 调段数（默认 16）。
    ranged: env.ZCODE_DEP_RANGED !== "0",
    segments: threshold(env, "ZCODE_DEP_SEGMENTS", DEFAULT_SEGMENTS),
    rangeRetries: threshold(env, "ZCODE_DEP_RANGE_RETRIES", DEFAULT_RANGE_RETRIES),
  };
  if (dep.kind === "python-wheels") {
    // 这一组的身份是每个 wheel 的 sha256，顶层 sha256 / bytes 不适用：按 kind 分开判，别的包照旧。
    checkWheelManifest(dep);
    if (url) {
      throw new Error(
        `「${dep.label}」是 ${dep.wheels.length} 个文件，--url 对不上号。要换来源请用 --source <目录>（目录里按清单文件名找 wheel）` +
          `或 --source <单个 wheel>（只换清单里同名的那个，其余仍下载）。`,
      );
    }
  } else if (dep.kind === "sdk-skeleton") {
    // 骨架是按模板从安装包当场拼的，没有下载来源。
    if (url || source) throw new Error(`「${dep.label}」是从安装包当场拼的，不用下载，--url / --source 对它不适用。重拼：zc_dep_install android-sdk --force`);
  } else if (dep.sha256 === "__TBD__" || !/^[0-9a-f]{64}$/.test(dep.sha256)) {
    throw new Error(`「${dep.label}」的校验值还没填进清单，这个包现在装不了（这是 App 的问题，不是你的操作问题）。`);
  }
  const dir = depDir(id, { home, env, cwd });
  const marker = readMarker(dir);
  if (!force && marker && markerMatches(dep, marker)) {
    // SDK 骨架的两个链接指向安装库目录，覆盖安装之后那个目录会变：每次 ensure 都核对一遍（装好了就不用重拼）。
    if (dep.kind === "sdk-skeleton") refreshSdkLinks(dir, dep, { env, log });
    // JDK 的补文件清单（repairFiles：libinstrument 与 libjdwp）：老项目缺了就只补缺的文件，不重装、不动别的文件。
    const missing = dep.kind === "termux-deb" ? missingRepairFiles(dep, dir) : [];
    if (missing.length === 0) return { dir, installed: false, from: "already", dep };
    await repairDependencyFiles({ dep, dir, missing, home, fetchImpl, log, options });
    return { dir, installed: false, from: "repaired", dep };
  }
  if (onlyIfInstalled) return null;
  if (existsSync(dir) && !marker) rmSync(dir, { recursive: true, force: true });
  if (existsSync(dir) && force) rmSync(dir, { recursive: true, force: true });

  const workRoot = join(dirname(dir), ".tmp");
  mkdirSync(workRoot, { recursive: true });
  const work = join(workRoot, `${id}-${process.pid}`);
  const staging = join(work, "stage");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    // ── 安卓 SDK 骨架（android-sdk）：不下载，按模板从安装包当场拼（几秒钟）──────────────────────
    if (dep.kind === "sdk-skeleton") {
      mkdirSync(staging, { recursive: true });
      log(`按模板拼${dep.label}（不下载）…`);
      const stats = buildSdkSkeleton({ dep, stageDir: staging, env, log });
      commitDep({
        staging, dir, home, log, files: stats.files, bytes: stats.bytes, label: dep.label, version: dep.version,
        record: {
          id: dep.id,
          version: dep.version,
          kind: "sdk-skeleton",
          layout: sdkLayoutId(dep.layout),
          links: stats.links,
          files: stats.files,
          unpackedBytes: stats.bytes,
          installedAt: new Date().toISOString(),
        },
      });
      writeProjectFile({ home, env, cwd, log });
      return { dir, installed: true, from: "按模板拼的（随安装包带）", dep };
    }
    // ── python-wheels 包组（py-data / py-pdf）：一组固定的 wheel，逐个下载/校验，再解到 <stage>/site-packages ──
    if (dep.kind === "python-wheels") {
      const given = source ? wheelOverrides(dep, resolve(source), home, log) : new Map();
      const wheelFiles = new Map();
      const wheelOrigins = new Map();
      for (const wheel of dep.wheels) {
        const local = given.get(wheel.file);
        if (local) {
          log(`校验本地文件中的 ${wheel.file}…`);
          verifyExpected(wheel, await sha256AndSize(local), `本地文件 ${local}`, `${wheel.name}（${wheel.file}）`);
          wheelFiles.set(wheel.file, local);
          wheelOrigins.set(wheel.file, `本地文件 ${short(local, home)}`);
          continue;
        }
        const downloaded = await downloadWheel(dep, wheel, join(work, `wheel-${wheel.file}`), options);
        wheelFiles.set(wheel.file, downloaded.path);
        wheelOrigins.set(wheel.file, downloaded.url);
      }
      mkdirSync(staging, { recursive: true });
      log(`${dep.wheels.length} 个 wheel 都校验通过，解开到 ${dep.sitePackages}…`);
      const stats = installWheels({
        wheels: dep.wheels,
        files: wheelFiles,
        origins: wheelOrigins,
        stageDir: staging,
        sitePackages: dep.sitePackages || "site-packages",
        extract: extractZip,
        readEntries: readZipEntries,
        entryPath,
        log,
      });
      commitDep({
        staging, dir, home, log, files: stats.files, bytes: stats.bytes, label: dep.label, version: dep.version,
        record: {
          id: dep.id,
          version: dep.version,
          wheels: stats.installed,
          files: stats.files,
          unpackedBytes: stats.bytes,
          installedAt: new Date().toISOString(),
        },
      });
      writeProjectFile({ home, env, cwd, log });
      return { dir, installed: true, from: `${dep.wheels.length} 个 wheel（逐个校验）`, dep };
    }

    // 拿到手的包从哪读：本地文件就直接读它，下载的先落到 .tmp 里。
    let mainPath = null;
    let mainInfo = null;
    let extras = [];
    let from = null;
    if (source) {
      // 用户或 AI 给的本地文件：一样要过校验值。转换要的依赖包仍然从清单里的源下。
      const file = resolve(source);
      if (!existsSync(file)) throw new Error(`找不到你给的这个文件：${source}`);
      log(`从本地文件装 ${dep.label}：${short(file, home)}`);
      mainInfo = await sha256AndSize(file);
      verifyExpected(dep, mainInfo, `本地文件 ${file}`);
      mainPath = file;
      from = `本地文件 ${short(file, home)}`;
      if (dep.kind === "termux-deb") {
        const problems = [];
        for (const candidate of dep.sources) {
          try {
            extras = await downloadExtras(dep, sourceTargets(dep, candidate).base, work, options);
            break;
          } catch (error) {
            problems.push(`${candidate.note}：${error && error.message ? error.message : error}`);
          }
        }
        if (extras.length === 0) {
          throw new Error(`${dep.label} 的依赖包没下下来（转换要用），试过：\n${problems.map((line) => `  - ${line}`).join("\n")}`);
        }
      }
    } else {
      // --url 指定了就走它，不再换源；否则按清单顺序试，慢的/卡住的自动放弃。
      let candidates;
      try {
        candidates = url ? [explicitTargets(dep, url)] : dep.sources.map((item) => sourceTargets(dep, item));
      } catch {
        throw new Error(`--url 不是合法的地址：${url}（要 http:// 或 https:// 开头的镜像根或主包地址）`);
      }
      // 多个源：先测速，从最快的开始下（--url 指定的不测，直接用它）。
      if (options.speedTest && !url && candidates.length > 1) candidates = await fastestFirst(candidates, options);
      const failures = [];
      const slowTargets = [];
      const rangedTried = new Set();
      const attempt = async (targets, rangedFallback) => {
        const set = await fetchPackageSet(dep, targets, work, rangedFallback ? { ...options, rangedFallback: true } : options);
        mainPath = set.main;
        mainInfo = set.info;
        extras = set.extras;
        from = targets.main;
      };
      const retryRanged = async (targets) => {
        rangedTried.add(targets.main);
        try {
          await attempt(targets, true);
          return true;
        } catch (error) {
          const why = error && error.message ? error.message : String(error);
          failures.push(`${targets.main}（分段并发）：${why}`);
          log(`分段并发也不行：${why}`);
          rmSync(join(work, `${dep.id}-main-${basename(new URL(targets.main).pathname)}`), { force: true });
          return false;
        }
      };
      for (const targets of candidates) {
        try {
          await attempt(targets, false);
          break;
        } catch (error) {
          const why = error && error.message ? error.message : String(error);
          failures.push(`${targets.main}：${why}`);
          log(`这个来源不行：${why}`);
          if (error.slow) slowTargets.push(targets);
          // 只有这一个源：慢 / 卡住时没有别的源可换，直接沿同一个地址分段并发重下。
          if (error.slow && options.ranged && candidates.length === 1 && (await retryRanged(targets))) break;
          rmSync(join(work, `${dep.id}-main-${basename(new URL(targets.main).pathname)}`), { force: true });
        }
      }
      // 多个源、全都试过还不行：如果里面有过「太慢/卡住」的源，拿第一个还没分段试过的地址再试一次。
      if (!mainPath && slowTargets.length > 0 && options.ranged) {
        const untried = slowTargets.find((targets) => !rangedTried.has(targets.main));
        if (untried) await retryRanged(untried);
      }
      if (!mainPath) {
        if (url) {
          throw new Error(`用 --url 指定的地址没装成：${url}\n  ${failures[0] || ""}\n校验值和大小必须和清单里的一致；对不上不会装。`);
        }
        throw new Error(
          `${dep.label} 没装成：试了 ${candidates.length} 个来源都不行。\n` +
            failures.map((line) => `  - ${line}`).join("\n") +
            `\n你可以用 --url 指定一个你测过更快的镜像（版本和 sha256 不能变），` +
            `或者自己找同一个文件（${dep.file}，${dep.bytesHint}，sha256 ${dep.sha256}）放到工作区，` +
            `然后运行：zc_dep_install ${id} --source <文件路径>\n` +
            `版本和校验值必须和上面一样，对不上不会装。`,
        );
      }
    }
    mkdirSync(staging, { recursive: true });
    log(`校验通过（sha256 ${dep.sha256.slice(0, 12)}…）。${dep.kind === "termux-deb" ? "解包并转换…" : "解压…"}`);
    let files;
    let bytes;
    let transform;
    if (dep.kind === "termux-deb") {
      const stats = await convertTermuxDeb({
        debPath: mainPath,
        extras: extras.map(({ extra, path }) => ({ ...extra, debPath: path, sha256: extra.fileSha256, bytes: extra.fileBytes })),
        spawnPath: findSpawnLibrary(env),
        stageDir: staging,
        log,
      });
      files = stats.files;
      bytes = stats.bytes;
      transform = { runpathChanges: stats.runpathChanges, cacertsBytes: stats.cacertsBytes, spawnAlign: `0x${stats.spawnAlign.toString(16)}`, spawnBytes: stats.spawnBytes };
      // 顺手把 1.6.5 新加的文件存进共用缓存：别的项目是老版本装的、缺这个文件时，43KB 就能补上，不用再下整包。
      for (const file of dep.repairFiles || []) {
        try {
          const fresh = join(staging, file.target);
          if (!matchesFile(fresh, file)) throw new Error(`${file.target} 和清单对不上（大小或 sha256）`);
          mkdirSync(repairCacheDir(home), { recursive: true });
          const cached = repairCachePath(home, file);
          if (!matchesFile(cached, file)) copyFileSync(fresh, cached);
        } catch (error) {
          log(`（存共用缓存没成功，不影响这次的 JDK：${error.message}）`);
        }
      }
    } else {
      const unpacked = extractZip(readFileSync(mainPath), staging, { strip: dep.strip, log });
      files = unpacked.files;
      bytes = unpacked.bytes;
    }
    commitDep({
      staging, dir, home, log, files, bytes, label: dep.label, version: dep.version,
      record: {
        id: dep.id,
        version: dep.version,
        sha256: dep.sha256,
        bytes: mainInfo.bytes,
        from,
        kind: dep.kind || "zip",
        files,
        unpackedBytes: bytes,
        ...(transform ? { transform } : {}),
        installedAt: new Date().toISOString(),
      },
    });
    // 这个缓存属于哪个项目：zc_dep_install 不经过 zc_project_cache，这里补上（不然项目管理里认不出）。
    writeProjectFile({ home, env, cwd, log });
    return { dir, installed: true, from, dep };
  } finally {
    // 中间文件全在 <项目缓存>/deps/.tmp 下面，装完就清掉；staging 已经改名走了。
    rmSync(work, { recursive: true, force: true });
  }
}

/** 校验值或大小对不上就抛错（消息里写清是哪个地址、差在哪）。通过返回 { sha256, bytes }。 */
function verifyExpected(expectation, info, where, label = null) {
  const name = label || `${expectation.label || expectation.name} ${expectation.version || ""}`.trim();
  const file = expectation.file || "";
  if (info.sha256 !== expectation.sha256) {
    throw new Error(
      `校验值对不上，不装：${where}\n  清单里的是 ${expectation.sha256}\n  拿到的文件是 ${info.sha256}\n` +
        `（版本不对、文件损坏、或者这个地址给的不是同一个文件。${name} 的包叫 ${file}。）`,
    );
  }
  if (expectation.bytes > 0 && info.bytes !== expectation.bytes) {
    throw new Error(`文件大小对不上，不装：${where}（清单里 ${expectation.bytes} 字节，拿到 ${info.bytes} 字节；sha256 是对的，请把清单里的大小改成实际的）`);
  }
  return info;
}

/** 装了哪些：[{ id, version, files, dir, unpackedBytes }]。 */
export function listInstalled(options) {
  const root = depsRoot(options);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== ".tmp")
    .map((entry) => {
      const dir = join(root, entry.name);
      const marker = readMarker(dir);
      return marker ? { ...marker, dir } : { id: entry.name, broken: true, dir };
    });
}

/** 纯函数：这个包装没装（登记文件在、版本和校验值都对得上）。shell 函数走「快路」时等价于这个判断。 */
export function isInstalled(id, options) {
  const dep = depById(id);
  const marker = dep ? readMarker(depDir(id, options)) : null;
  return Boolean(dep && marker && markerMatches(dep, marker));
}

/** 命令行入口。[argv] 是不含 node 和脚本名的参数。返回退出码（0 正常、2 用法、3 没装）。 */
export async function main(argv) {
  const [command, id, ...rest] = argv;
  const stderr = (text) => process.stderr.write(`${text}\n`);
  const dep = depById(id);
  if (command === "sources") {
    if (!dep) throw new Error(`没有叫「${id}」的包`);
    if (dep.kind === "python-wheels") {
      process.stdout.write(`${dep.label} ${dep.version}：${dep.wheels.length} 个 wheel，下载${dep.bytesHint}（不跑 pip、不做依赖解析）。\n`);
      for (const wheel of dep.wheels) {
        process.stdout.write(`\n${wheel.file}\n  ${wheel.bytes} 字节，sha256 ${wheel.sha256}\n  来源（按顺序试；单源慢了会自动分段并发）：\n`);
        for (const source of wheel.sources) process.stdout.write(`    - ${source.note}：${source.url}\n`);
      }
      process.stdout.write(`\n整组必须齐：可以用本地目录里的若干 wheel：zc_dep_install ${dep.id} --source <目录>（按清单文件名找，逐个校验）\n`);
      process.stdout.write(`也可以只换其中一个：zc_dep_install ${dep.id} --source <清单里同名的 .whl>（其余仍按清单下载）\n`);
      return 0;
    }
    if (dep.kind === "sdk-skeleton") {
      const layout = dep.layout;
      process.stdout.write(`${dep.label} ${dep.version}：不下载，按模板从安装包当场拼（${dep.bytesHint}）。\n`);
      process.stdout.write(`  platforms/android-${layout.platform.api}：android.jar（链接到安装包）、build.prop、source.properties、core-for-system-modules.jar\n`);
      for (const version of layout.buildTools) {
        process.stdout.write(`  build-tools/${version}：source.properties、core-lambda-stubs.jar、${layout.placeholders.join(" / ")}（空占位）\n`);
      }
      process.stdout.write(`  根下的 aapt2：指向安装库目录 libaapt2.so 的链接（gradle 用它当 aapt2FromMavenOverride）\n`);
      process.stdout.write(`随安装包带的两个真文件（拼之前核对大小和 sha256）：${dep.bundled.map((file) => `${file.name}（${file.bytes} 字节）`).join("、")}\n`);
      process.stdout.write(`重拼（比如安装包升级后链接断了）：zc_dep_install android-sdk --force\n`);
      return 0;
    }
    process.stdout.write(`${dep.label} ${dep.version}：文件 ${dep.file}，${dep.bytesHint}，sha256 ${dep.sha256}\n来源（按顺序试，慢了/卡住会自动换下一个）：\n`);
    for (const source of dep.sources) process.stdout.write(`  - ${source.note}：${source.url}\n`);
    if (dep.extra && dep.extra.length > 0) {
      process.stdout.write(`转换还要同一个仓库里的 ${dep.extra.length} 个包（名字和 sha256 钉在清单里）：${dep.extra.map((item) => item.file).join("、")}\n`);
    }
    process.stdout.write(`可以用 --url 指定你测过更快的镜像（镜像根地址或以 / 结尾，也可以直接给主包的 URL）：zc_dep_install ${dep.id} --url <地址>\n`);
    process.stdout.write(`也可以用本地文件：zc_dep_install ${dep.id} --source <文件路径>（版本和校验值必须一致）\n`);
    return 0;
  }
  if (command === "status") {
    const all = listInstalled().filter((item) => !dep || item.id === dep.id);
    process.stdout.write(`${JSON.stringify(all, null, 2)}\n`);
    return 0;
  }
  if (command === "home") {
    if (!dep) throw new Error(`没有叫「${id}」的包`);
    if (isInstalled(id)) {
      process.stdout.write(`${depDir(id)}\n`);
      return 0;
    }
    stderr(`「${dep.label}」还没装到这个项目里（它是项目级依赖，每个项目第一次用时各装一份）。装：zc_dep_install ${dep.id}`);
    return 3;
  }
  if (command === "ensure" || command === "install") {
    const sourceIndex = rest.indexOf("--source");
    const source = sourceIndex >= 0 ? rest[sourceIndex + 1] : undefined;
    const urlIndex = rest.indexOf("--url");
    const url = urlIndex >= 0 ? rest[urlIndex + 1] : undefined;
    const force = rest.includes("--force");
    const result = await ensureDep({ id, source, url, force: force || command === "install", log: stderr });
    process.stdout.write(`${result.dir}\n`);
    return 0;
  }
  stderr(
    "用法：node project-deps.mjs <ensure|home|install|status|sources> <包> [--source 文件] [--url 地址] [--force]\n" +
      `包：${DEPS.map((item) => `${item.id}（${item.label} ${item.version}）`).join("、")}\n` +
      `python-wheels 包（py-data / py-pdf）是固定的 wheel 清单（不跑 pip、不做依赖解析）：--source 可以给目录，也可以给清单里同名的单个 wheel。`,
  );
  return 2;
}

if (process.argv[1]) {
  // 「我是不是被直接运行的入口」：两边的路径都要先解析符号链接再比。手机上同一个文件有两种写法
  // （/data/user/0/… 和 /data/data/…），只按字符串比会不相等，main() 就一次也不跑、静默退出 0——
  // 1.6.0 真机上 `java -version` 拿不到 JDK 目录就是这个原因（2026-12-09）。
  const entry = realpathOrNull(process.argv[1]);
  const self = realpathOrNull(fileURLToPath(import.meta.url));
  if (entry && self && entry === self) {
    main(process.argv.slice(2)).then(
      (code) => process.exit(code),
      (error) => {
        process.stderr.write(`${error && error.message ? error.message : error}\n`);
        process.exit(1);
      },
    );
  }
}

/** realpathSync 的容错版：读不到就返回 null（那就当不是入口）。 */
function realpathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
