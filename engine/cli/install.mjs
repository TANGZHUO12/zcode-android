// CLI 的安装和删除。1.6.6。
//
// 谁发起：**模型可以装**（用户在对话里说「装个 libtv」，模型调 cli_install），删只在设置页（模型手里没有删除工具）。
// 装的动作在这里跑——引擎进程里（模型那一侧的进程写不进 files/cli，那是护栏的受保护目录）。
//
// 同一时刻只装一个：引擎里用一个开关挡着（模型连点两下、或者同时装两个工具，第二个立刻收到「正在装，等它装完」），
// 不会两个一起抢临时目录。
//
// 装的过程（任何一步不对就整份回滚，不留半个工具）：
//   0. 先清掉上次装到一半被杀掉留下的 .staging-* / .old-* 目录
//   1. 按清单里的地址**流式**下载到缓存（同一个包已经下好且核对过就直接用）；
//      边下边计字节，超过清单里记的大小立刻中止；总超时 180 秒、30 秒没有新数据也算失败；
//      失败时半截文件删掉，抛带中文原因的错
//   2. 核对大小和 sha256（钉在清单里，边读边算，不把整个包读进内存）
//   3. 解 zip（复用文档解析那个 zip 读取器；只取清单里写的那一个条目）
//   4. 核对入口存在、有执行位
//   5. 原子换：旧目录先改名 .old-<名字> → staging 改名到位 → 删掉 .old-（新装时没有旧目录这一步）
//   6. 更新注册表：先写新、读回来核对、才认（红线二的做法）；核对不过就把旧目录换回去
// 更新：清单版本比已装的新 → 走上面整套，返回「从 X 更新到 Y」；同样版本才是「已经装好了」；
//       清单版本比已装的旧 → 不降级，如实说明。**家目录（files/cli-home/<名字>）一律不动**（里面有用户的登录凭据）。
// 删的过程：删目录 → 更新注册表 → 核对目录真的没了（真删，不是从界面上藏起来）；它的家一起删干净。
import { createHash } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { openZip } from "../documents/zip.mjs";
import { CATALOG, catalogEntry, homeDir, readRegistry, removeDirectory, toolDir, writeRegistry } from "./state.mjs";

/** 下载的总时限。 */
const DOWNLOAD_TIMEOUT_MS = 180_000;
/** 多久没有新数据就算卡住了。 */
const IDLE_TIMEOUT_MS = 30_000;

/** 正在装的那个工具的名字；同一时刻只装一个。 */
let installing = null;

/** 边读边算 sha256（几十 MB 的包不整个读进内存）。 */
function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

function durationText(ms) {
  return ms >= 1_000 ? `${Math.round(ms / 1_000)} 秒` : `${ms} 毫秒`;
}

/** 等写流排空；它出错或者 [limitMs] 内没排空就抛错（不留一个永远挂着的等待）。 */
function waitForDrain(out, limitMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`写安装包的时候卡住了（${durationText(limitMs)}没有写进去）：存储空间满了吗？`)), limitMs);
    const done = (error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    out.once("drain", () => done());
    out.once("error", done);
    out.once("close", () => done(new Error("写安装包的流被提前关掉了")));
  });
}

/**
 * 下载到文件：流式写、边下边计字节。超过 expectedBytes 立刻中止；总超时和「没新数据」超时都中止。
 * 失败时删掉半截文件，抛的错里有中文原因。
 * [timeouts] 只给测试调小用，正常走上面的常量。
 */
async function fetchTo(url, file, expectedBytes, log, { totalMs, idleMs }) {
  const controller = new AbortController();
  let reason = "";
  let idle = null;
  let written = 0;
  let out = null;
  const total = setTimeout(() => {
    reason = `下载超时（超过 ${durationText(totalMs)}），已经停下了`;
    controller.abort();
  }, totalMs);
  const armIdle = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      reason = `下载卡住了（${durationText(idleMs)}没有新数据），已经停下了`;
      controller.abort();
    }, idleMs);
  };
  try {
    const response = await fetch(url, { redirect: "follow", signal: controller.signal });
    if (!response.ok) throw new Error(`下载返回 HTTP ${response.status}（${url}）`);
    if (!response.body) throw new Error("下载没有给出数据流");
    // 服务器自己报的大小先看一眼，能早失败就早失败。
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > expectedBytes) {
      throw new Error(`安装包比清单里记的大（服务器说有 ${declared} 字节，清单是 ${expectedBytes} 字节），不装。`);
    }
    mkdirSync(join(file, ".."), { recursive: true });
    out = createWriteStream(file);
    // 写盘出错（比如空间满了）也要能停下来：一直挂着就会把总超时也熬过去。
    let writeError = null;
    out.on("error", (error) => {
      writeError = error;
    });
    armIdle();
    const reader = response.body.getReader();
    for (;;) {
      if (writeError) throw writeError;
      const { done, value } = await reader.read();
      if (done) break;
      written += value.length;
      if (written > expectedBytes) {
        throw new Error(`安装包比清单里记的大（已经下了 ${written} 字节，清单是 ${expectedBytes} 字节），不装。`);
      }
      if (!out.write(value)) {
        // 等它排空。这一等也要能停：盘写满了「排空」永远不来，干等会把总超时也熬过去、互斥的开关永远不放。
        await waitForDrain(out, idleMs);
      }
      if (writeError) throw writeError;
      armIdle();
    }
    await new Promise((resolve, reject) => {
      out.once("error", reject);
      out.end((error) => (error ? reject(error) : resolve()));
    });
    out = null;
  } catch (error) {
    controller.abort();
    if (out) {
      out.destroy();
      out = null;
    }
    // 半截文件一律不留：下次要么重新下，要么用核对过的整包。
    rmSync(file, { force: true });
    if (reason) throw new Error(reason);
    throw new Error(`下载失败：${error && error.message ? error.message : String(error)}`);
  } finally {
    clearTimeout(total);
    if (idle) clearTimeout(idle);
  }
  log(`下载完成：${written} 字节`);
  return written;
}

/** 装之前清掉上次装到一半留下的临时目录（进程被杀、手机重启都会留下）。 */
function cleanStale(appDir, log) {
  const root = join(appDir, "files", "cli");
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return; // 目录都还没有：没什么可清的
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith(".staging-") && !entry.name.startsWith(".old-")) continue;
    try {
      rmSync(join(root, entry.name), { recursive: true, force: true });
      log(`清掉了上次留下的 ${entry.name}`);
    } catch (error) {
      log(`清不掉上次留下的 ${entry.name}：${error.message}`);
    }
  }
}

/** 版本比较：按数字段比（1.2.0 > 1.0；1.0 和 1.0.0 算一样）。 */
function compareVersions(left, right) {
  const parts = (value) => String(value).split(/[^0-9]+/).filter((part) => part !== "").map(Number);
  const a = parts(left);
  const b = parts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * 装一个清单里的工具。返回 { ok, name, version } 或抛错（带中文原因）。
 * 更新时多带 { updated: true, from, to }；清单版本比已装的旧时带 { catalogOlder: true, catalogVersion }。
 * @param {{ appDir: string, cacheDir: string, log?: (message: string) => void,
 *           downloadTimeoutMs?: number, idleTimeoutMs?: number }} options // 后两个只给测试调小
 */
export async function installTool(name, { appDir, cacheDir, log = () => {}, downloadTimeoutMs, idleTimeoutMs }) {
  const entry = catalogEntry(name);
  if (!entry) throw new Error(`清单里没有「${name}」。能装的是：${listNames().join("、")}。只能装清单里的工具，不能传网址。`);
  if (installing) throw new Error(`正在装「${installing}」，等它装完再试。同一时刻只能装一个。`);
  installing = entry.name;
  try {
    return await installOne(entry, {
      appDir,
      cacheDir,
      log,
      totalMs: downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS,
      idleMs: idleTimeoutMs ?? IDLE_TIMEOUT_MS,
    });
  } finally {
    installing = null;
  }
}

async function installOne(entry, { appDir, cacheDir, log, totalMs, idleMs }) {
  cleanStale(appDir, log);
  const dir = toolDir(appDir, entry.name);
  const home = homeDir(appDir, entry.name);
  const cliRoot = join(appDir, "files", "cli");
  const registry = readRegistry(appDir);
  const record = registry[entry.name];
  const installed = Boolean(record && record.executable && existsSync(join(dir, record.executable)));

  // 已装的版本和清单里的版本比一比：一样才算「已经装好了」，清单旧了不降级，清单新了走更新。
  if (installed) {
    const order = record.version ? compareVersions(entry.version, record.version) : 1;
    if (order === 0) {
      return { ok: true, name: entry.name, version: entry.version, already: true };
    }
    if (order < 0) {
      log(`清单里是 ${entry.version}，已装的是 ${record.version}，不降级`);
      return { ok: true, name: entry.name, version: record.version, catalogOlder: true, catalogVersion: entry.version };
    }
  }
  const previousVersion = installed ? record.version : null;
  if (previousVersion) log(`更新 ${entry.name}：${previousVersion} → ${entry.version}`);

  const staging = join(cliRoot, `.staging-${entry.name}-${process.pid}`);
  const archive = join(cacheDir, "cli", `${entry.name}-${entry.version}.zip`);
  removeDirectory(staging);
  mkdirSync(staging, { recursive: true });
  try {
    // 1–2 下载并核对
    let usable = false;
    if (existsSync(archive) && statSync(archive).size === entry.bytes) {
      usable = (await sha256(archive)) === entry.sha256;
    }
    if (!usable) {
      rmSync(archive, { force: true });
      log(`下载 ${entry.name} ${entry.version}`);
      await fetchTo(entry.url, archive, entry.bytes, log, { totalMs, idleMs });
    }
    const gotBytes = statSync(archive).size;
    if (gotBytes !== entry.bytes) {
      rmSync(archive, { force: true });
      throw new Error(`安装包大小不对（${gotBytes}，应为 ${entry.bytes}）`);
    }
    const gotHash = await sha256(archive);
    if (gotHash !== entry.sha256) {
      rmSync(archive, { force: true });
      throw new Error(`安装包的校验值对不上（${gotHash}），不装。可能是版本变了，或者下载被换过。`);
    }
    // 3 解包（只取清单里的那一个条目）
    const zip = openZip(archive, { maxEntries: 64, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024 });
    try {
      if (!zip.has(entry.entry)) throw new Error(`安装包里没有 ${entry.entry}（这个版本的结构变了？）`);
      const target = join(staging, entry.executable);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, zip.read(entry.entry));
      chmodSync(target, 0o755);
    } finally {
      zip.close();
    }
    // 4 核对入口
    const staged = join(staging, entry.executable);
    if (!existsSync(staged) || statSync(staged).size < 1024) throw new Error("解出来的程序不对劲（太小或者不在）");
    // 5 原子换：旧目录先改名，再把 staging 换上去。staging 和工具目录在同一个文件系统里，改名是原子的。
    mkdirSync(cliRoot, { recursive: true });
    const oldDir = join(cliRoot, `.old-${entry.name}`);
    removeDirectory(oldDir);
    if (existsSync(dir)) renameSync(dir, oldDir);
    try {
      renameSync(staging, dir);
      // 6 注册表：写新 → 读回核对 → 才认
      const next = readRegistry(appDir);
      next[entry.name] = {
        name: entry.name,
        version: entry.version,
        kind: entry.kind,
        executable: entry.executable,
        installedAt: new Date().toISOString(),
        sha256: entry.sha256,
      };
      writeRegistry(appDir, next);
      const check = readRegistry(appDir)[entry.name];
      if (!check || check.version !== entry.version) throw new Error("注册表没写进去（写完读回来对不上）");
    } catch (error) {
      // 换回去，让旧的还能用：目录换回旧版本，注册表也写回原来那一份（刚才那次可能已经写成了新版本号）。
      removeDirectory(dir);
      if (existsSync(oldDir)) renameSync(oldDir, dir);
      try {
        writeRegistry(appDir, registry);
      } catch (restoreError) {
        log(`注册表没能写回原来的样子：${restoreError.message}`);
      }
      throw error;
    }
    try {
      removeDirectory(oldDir);
    } catch (error) {
      // 删不掉只是留个残留目录（下次装之前会清），程序本身已经换好了。
      log(`旧的 ${oldDir} 没删掉：${error.message}`);
    }
    // 家目录只在没有的时候建：更新时一律不动（登录凭据在里面）。
    mkdirSync(home, { recursive: true });
    pruneCache({ cacheDir, log });
    log(previousVersion ? `更新好了：${entry.name} ${previousVersion} → ${entry.version}` : `装好了：${entry.name} ${entry.version}`);
    if (previousVersion) {
      return { ok: true, name: entry.name, version: entry.version, updated: true, from: previousVersion, to: entry.version };
    }
    return { ok: true, name: entry.name, version: entry.version };
  } catch (error) {
    removeDirectory(staging);
    throw error;
  }
}

/**
 * 删一个工具：目录、注册表里的条目、它的家，一起删干净，然后核对真的没了。
 * 只删这个工具自己的目录；不动工作区、不动会话、不动用户数据。
 */
export function removeTool(name, { appDir, log = () => {} }) {
  const registry = readRegistry(appDir);
  const record = registry[name];
  const dir = toolDir(appDir, name);
  const home = homeDir(appDir, name);
  if (!record && !existsSync(dir)) throw new Error(`没有装「${name}」`);
  removeDirectory(dir);
  removeDirectory(home);
  const next = { ...registry };
  delete next[name];
  writeRegistry(appDir, next);
  // 核对：目录和注册表条目都必须真的没了
  if (existsSync(dir)) throw new Error(`删不掉：${dir} 还在（可能有进程正在用它）`);
  if (readRegistry(appDir)[name]) throw new Error("注册表里的条目没删掉");
  log(`删掉了：${name}（目录和它的家都清掉了）`);
  return { ok: true, name };
}

/** 清单里能装的名字（从 CATALOG 派生，不另写一份）。 */
export function listNames() {
  return CATALOG.map((entry) => entry.name);
}

/**
 * 下载缓存里只留清单上当前版本的包：换版本之后旧版本的 zip（libtv 一个 28 MB）别一直占着地方。
 * 名字不在「<工具>-<版本>.zip」这个样子上的一概不动（那不是我们放的）。
 */
export function pruneCache({ cacheDir, log = () => {} }) {
  const dir = join(cacheDir, "cli");
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const keep = new Set(CATALOG.map((entry) => `${entry.name}-${entry.version}.zip`));
  for (const name of entries) {
    const match = /^(.+)-([0-9][0-9A-Za-z.]*)\.zip$/.exec(name);
    if (!match || keep.has(name)) continue;
    try {
      rmSync(join(dir, name), { force: true });
      log(`清掉了旧版本的安装包 ${name}`);
    } catch {
      // 删不掉就留着，下次再清
    }
  }
}
