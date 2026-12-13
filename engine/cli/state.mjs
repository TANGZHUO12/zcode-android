// CLI 环境：能装哪些工具（清单）、已经装了哪些（注册表）、各自的目录。1.6.6。
//
// 目录（都在 App 私有目录里）：
//   files/cli/<名字>/            程序本体（护栏里是受保护目录：模型只读，装和删由引擎做）
//   files/cli-home/<名字>/       这个工具自己的家（凭据、缓存；护栏里是秘密目录，模型连读都不许，
//                                只有这个工具的进程能读写——见 guard.c 的 cliHome 例外）
//   files/cli/registry.json      已装的清单（名字、版本、装的时间、入口）
//
// 清单（CATALOG）是**精选目录**：模型只能按名字装，不能传任意网址。第一版只有 libtv（官方 Linux arm64 版，
// glibc 程序），走安装库目录里的 libzccli 启动器。这一版只支持 kind 为 "glibc" 的条目（见 run.mjs）。
//
// 下载地址和校验值钉死在这里：官方不公布 libtv 的校验值，这是 2026-12-13 从官方静态站下下来之后自己算的
// （27,907,178 字节）。换版本时改这三行，并重跑 tools/test-cli.mjs。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CATALOG = [
  {
    name: "libtv",
    // glibc：官方 Linux 版，走 libzccli 启动器（glibc 2.31 + 垫片 + glibc 版护栏）。
    kind: "glibc",
    version: "1.2.0",
    description: "LibTV 命令行：操作 LibTV 的画布、生成图片 / 视频、下载产物。用法见它自己的 --help。",
    url: "https://liblibai-web-static.liblib.cloud/cli/1.2.0/libtv-linux-arm64.zip",
    sha256: "d5646d2114c5f0d835edd07d315cb8c832de519f64715a5fa74a26a0ee07a164",
    bytes: 27907178,
    // 压缩包里的路径（-1 表示去掉一层目录）。安装时只取这一个文件，别的不要。
    entry: "libtv-linux-arm64/libtv",
    executable: "bin/libtv",
    // 它的帮助里写着的、手机上能用的几条（给技能和工具说明指路）。
    note: "第一次用要先 `libtv login`（浏览器或手机号），登录凭据存在它自己的家里。",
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

function registryFile(appDir) {
  return join(appDir, "files", "cli", "registry.json");
}

/** 已装的清单：{ [名字]: { name, version, kind, installedAt, executable } }。读不出来就当空的。 */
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

/** 已装的工具：注册表里、而且目录和入口都还在的那些。返回 [{ name, ..., installedAt, bytes, homeBytes }]。 */
export function installedTools(appDir) {
  const registry = readRegistry(appDir);
  const result = [];
  for (const [name, record] of Object.entries(registry)) {
    const dir = toolDir(appDir, name);
    const executable = record && record.executable ? join(dir, record.executable) : "";
    if (!executable || !existsSync(executable)) continue;
    const home = homeDir(appDir, name);
    const homeBytes = directorySize(home);
    result.push({
      name,
      version: record.version ?? "?",
      kind: record.kind ?? "glibc",
      installedAt: record.installedAt ?? null,
      executable: record.executable,
      bytes: directorySize(dir) + homeBytes,
      homeBytes,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "en"));
}
