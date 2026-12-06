// git 工具的实现：把 isomorphic-git（纯 JS 的 git，单文件在 engine/vendor/isomorphic-git/）包成给模型用的几个操作。
// 服务层（MCP、stdio）在 server.mjs，登记进 ZCode 配置在 register.mjs，给模型看的说明在 skills/git/。
//
// 这个进程跑在智能体的进程树里，带着文件护栏（engine/file-guard.cjs）：仓库只能在 App 自己的目录或 Download 里。
// 所以这里不另做路径白名单——越界的路径会被护栏拦下，这里只把那个错翻成一句人话。
//
// 能力是 git 的子集（isomorphic-git 的边界，技能里也写了）：没有 rebase、submodule、hooks、SSH；远端只走 HTTP(S)。
// push 的凭据保存在 ~/.zcode/git-credentials.json（按主机），不进日志、不出现在任何返回里。
import fs from "node:fs";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { git, http } from "../vendor/isomorphic-git/isomorphic-git.bundle.mjs";
import { splitLines, unifiedDiff } from "./diff.mjs";

const HOME = process.env.HOME || ".";
/** 凭据：{ "github.com": { "username": "…", "password": "token" } }（按主机；也可以写成 "用户名@主机"）。 */
export const CREDENTIALS_FILE = join(HOME, ".zcode", "git-credentials.json");
/** 提交时的署名：{ "name": "…", "email": "…" }。 */
export const IDENTITY_FILE = join(HOME, ".zcode", "gitconfig.json");
const DEFAULT_IDENTITY = { name: "涂鸦zcode", email: "zcode@localhost" };
/** 网络操作（克隆、拉、推）最多等多久。 */
const NETWORK_TIMEOUT_MS = 300_000;
/** 做网络操作之前先探一下远端通不通：免得模型对着一个含糊的超时干等。 */
const PROBE_TIMEOUT_MS = 15_000;
const DIFF_MAX_CHARS = 20_000;
const DIFF_MAX_FILE_BYTES = 400_000;
/** 合并遇到冲突时把信息记在这里（.git 目录下），解决完冲突提交时用得上。 */
const MERGE_FILE = "ZCODE_MERGE.json";

/** 给模型看的错：message 会原样返回给模型。 */
export class GitError extends Error {}

let httpClient = http;
/** 换掉 isomorphic-git 的 HTTP 客户端（测试时用一个假的）。 */
export function setHttpClient(client) {
  httpClient = client;
}

const short = (oid) => (typeof oid === "string" ? oid.slice(0, 7) : String(oid));
const firstLine = (text) => String(text ?? "").split("\n")[0];
const when = (timestamp) => new Date(timestamp * 1000).toISOString().replace("T", " ").slice(0, 16);
const given = (value) => value !== undefined && value !== null && String(value).trim() !== "";
const messageOf = (error) => String(error?.message ?? error);

// ── 路径、凭据、署名 ────────────────────────────────────────────────────────

/** 仓库目录：给了就按给的（相对路径从当前目录算）；没给就从当前目录往上找有 .git 的那一层。 */
export function repoDir(input, cwd = process.cwd()) {
  if (!given(input)) {
    let current = cwd;
    for (;;) {
      if (existsSync(join(current, ".git"))) return current;
      const parent = dirname(current);
      if (parent === current) throw new GitError("没有给仓库目录（path），当前目录也不是 git 仓库。先 git_init，或者把 path 写成仓库所在的目录。");
      current = parent;
    }
  }
  return resolve(cwd, String(input));
}

function requireRepo(dir) {
  if (!existsSync(join(dir, ".git"))) throw new GitError(`「${dir}」不是 git 仓库（里面没有 .git）。新的项目先 git_init；要拿远端的项目用 git_clone。`);
}

function readJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function hostOf(url) {
  try {
    const parsed = new URL(String(url));
    return { hostname: parsed.hostname, username: parsed.username };
  } catch {
    return { hostname: "", username: "" };
  }
}

/** 某个地址对应的凭据：先按「用户名@主机」找，再按主机找。没有返回 undefined。 */
export function credentialsFor(url) {
  const { hostname, username } = hostOf(url);
  const all = hostname ? readJson(CREDENTIALS_FILE) : null;
  const entry = all && ((username && all[`${username}@${hostname}`]) || all[hostname]);
  if (!entry || typeof entry !== "object" || typeof entry.password !== "string" || entry.password === "") return undefined;
  // 用户名没写就按各家的惯例：GitHub 的 token 用户名是 x-access-token，Gitee 是 oauth2。
  const fallback = /(^|\.)github\.(com|eu)$/.test(hostname) ? "x-access-token" : /(^|\.)gitee\.com$/.test(hostname) ? "oauth2" : "git";
  return { username: given(entry.username) ? String(entry.username) : fallback, password: entry.password };
}

function missingCredentials(hostname) {
  return (
    `还没有保存 ${hostname || "这个远端"} 的凭据，推送不了。请用户提供这个平台的 token，由你写进 ${CREDENTIALS_FILE}：` +
    `{"${hostname || "主机名"}": {"username": "…", "password": "token"}}` +
    "（GitHub 的 username 写 x-access-token，Gitee 写 oauth2；不写 username 也会按这个惯例补上）。写完再重试，不要在对话里重复 token。"
  );
}

/** 提交时的署名：参数里给的 → ~/.zcode/gitconfig.json → 仓库自己配的 → 默认的。 */
export async function identity(dir, parameter) {
  const name = given(parameter?.name) ? String(parameter.name) : "";
  const email = given(parameter?.email) ? String(parameter.email) : "";
  if (name && email) return { name, email };
  const config = readJson(IDENTITY_FILE);
  let finalName = name || config?.name;
  let finalEmail = email || config?.email;
  if (existsSync(join(dir, ".git"))) {
    try { finalName ||= (await git.getConfig({ fs, gitdir: join(dir, ".git"), path: "user.name" })) || undefined; } catch {}
    try { finalEmail ||= (await git.getConfig({ fs, gitdir: join(dir, ".git"), path: "user.email" })) || undefined; } catch {}
  }
  return { name: String(finalName || DEFAULT_IDENTITY.name), email: String(finalEmail || DEFAULT_IDENTITY.email) };
}

/** 给 isomorphic-git 的认证回调。缺凭据时不打断：公开仓库不带凭据也能克隆；私有仓库会在被拒时得到说明。 */
function auth() {
  return {
    onAuth: (url) => credentialsFor(url),
    onAuthFailure: (url) => {
      throw new GitError(`远端 ${hostOf(url).hostname || ""} 拒绝了凭据：用户名或 token 不对，或者这个 token 没有这个仓库的权限。`);
    },
  };
}

// ── 把底层错误翻成给模型看的话 ─────────────────────────────────────────────

export function friendly(error, what = "") {
  if (error instanceof GitError) return error;
  const message = messageOf(error);
  const code = error?.code;
  const name = error?.name ?? "";
  const status = error?.statusCode ?? error?.status;
  const prefix = what ? `${what}失败：` : "";
  if (code === "EACCES" || /file access scope/i.test(message)) return new GitError(`${prefix}这个路径不在允许访问的文件范围内（只能读写 App 自己的目录和 Download）。`);
  if (code === "NotFoundError" || name === "NotFoundError") return new GitError(`${prefix}找不到要用的东西（${firstLine(message)}）。`);
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|ERR_SOCKET|ERR_CONNECTION/i.test(`${code} ${message} ${name}`)) {
    return new GitError(
      `${prefix}连不上远端（网络超时或被拒绝）。这台手机所在的网络可能访问不了它的 git 端点（实测过：P26 上 GitHub 的 git 端点连不上、Gitee 可以）。` +
        "换网络或代理，或者换一个地址。",
    );
  }
  if (status === 401 || status === 403) return new GitError(`${prefix}远端拒绝了（HTTP ${status}）：用户名或 token 不对，或者没有这个仓库的权限。`);
  if (status === 404) return new GitError(`${prefix}远端返回 404：地址不对，或者这是私有仓库而没有凭据。`);
  if (name === "PushRejectedError" || /push rejected|fast-forward/i.test(message)) {
    return new GitError(`${prefix}远端拒绝了这次推送：远端上有本地没有的提交（别人推过，或者这个仓库不是最新的）。先用 git_pull 拿下来、有冲突就先解决，再 git_push。`);
  }
  if (name === "UserCanceledError") return new GitError(`${prefix}已取消。`);
  if (name === "CheckoutConflictError" || name === "IndexResetError") {
    return new GitError(`${prefix}切换会覆盖工作区里还没提交的改动（${(error.filepaths ?? []).slice(0, 10).join("、")}）。先 git_commit，或者先处理掉这些改动。`);
  }
  if (name === "FastForwardError") return new GitError(`${prefix}不能快进：两边的提交已经分叉了。`);
  if (name === "AlreadyExistsError") return new GitError(`${prefix}已经有了（${firstLine(message)}）。`);
  return new GitError(`${prefix}${firstLine(message).slice(0, 300)}`);
}

function withTimeout(promise, ms, what) {
  return new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new GitError(`${what}超过 ${Math.round(ms / 1000)} 秒还没完成，不再等了。网络慢的话换个网络再试；大的仓库可以先只克隆最近一次提交（depth=1）。`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        done(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** 网络操作之前探一下远端：任何 HTTP 应答（哪怕是 401、404）都说明连得上。连不上返回一句说明。 */
async function probe(url) {
  if (!/^https?:\/\//i.test(String(url))) return null;
  const host = hostOf(url).hostname;
  try {
    const response = await fetch(`${String(url).replace(/\/+$/, "")}/info/refs?service=git-upload-pack`, { redirect: "follow", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    await response.body?.cancel().catch(() => {});
    return null;
  } catch (error) {
    const cause = error?.cause ?? error;
    if (/timeout|abort/i.test(`${cause?.name ?? ""} ${cause?.message ?? ""} ${error?.name ?? ""}`)) {
      return new GitError(
        `连不上 ${host}：${PROBE_TIMEOUT_MS / 1000} 秒内没有应答。这台手机所在的网络可能访问不了它的 git 端点（实测过：P26 上 GitHub 的 git 端点连不上、Gitee 可以）。换网络或代理，或者换一个地址。`,
      );
    }
    return friendly(cause, `连接 ${host || "远端"}`);
  }
}

// ── 状态 ───────────────────────────────────────────────────────────────────

/**
 * statusMatrix 的一行 [文件, 在不在 HEAD, 工作区和 HEAD 比, 暂存区和 HEAD 比] 翻成 git status 的说法。
 * 工作区：0 没有、1 和 HEAD 一样、2 和 HEAD 不一样。暂存区：0 没有、1 和 HEAD 一样（也就是没暂存）、
 * 2 和工作区一样（暂存好了）、3 和工作区不一样（暂存之后又改过）。
 * （2026-12-06 逐个状态实测过的，不是照文档抄的。）
 */
const STATUS = {
  "0,2,0": ["新文件（还没暂存）", "??"],
  "0,2,2": ["新文件（已暂存）", "A "],
  "0,2,3": ["新文件（已暂存，之后又改过）", "AM"],
  "1,2,1": ["已修改（还没暂存）", " M"],
  "1,2,2": ["已修改（已暂存）", "M "],
  "1,2,3": ["已修改（已暂存，之后又改过）", "MM"],
  "1,0,1": ["已删除（还没暂存）", " D"],
  "1,0,0": ["已删除（已暂存）", "D "],
  "1,2,0": ["删除已暂存，但工作区里又出现了一份不一样的", "D?"],
};

/** 仓库里所有的改动：[{ file, text, code, staged, unsaved }]，按文件名排序。 */
export async function changes(dir) {
  const matrix = await git.statusMatrix({ fs, dir });
  const out = [];
  for (const [file, head, workdir, stage] of matrix) {
    const entry = STATUS[`${head},${workdir},${stage}`];
    if (!entry) continue;
    out.push({ file, text: entry[0], code: entry[1], head, workdir, stage });
  }
  return out.sort((left, right) => (left.file < right.file ? -1 : 1));
}

/** 这一次提交要暂存哪些（[only] 给了就只管这几个文件）：工作区里没有的删除，其余没暂存好的加上。 */
export function stagingPlan(list, only) {
  const add = [];
  const remove = [];
  for (const change of list) {
    if (only && !only.includes(change.file)) continue;
    if (change.workdir === 0) remove.push(change.file);
    else if (change.stage !== 2) add.push(change.file);
  }
  return { add, remove };
}

async function currentBranch(dir) {
  return (await git.currentBranch({ fs, dir })) ?? "";
}

async function remotes(dir) {
  try {
    return await git.listRemotes({ fs, dir });
  } catch {
    return [];
  }
}

async function setRemote(dir, name, url) {
  if ((await remotes(dir)).some((item) => item.remote === name)) {
    await git.setConfig({ fs, gitdir: join(dir, ".git"), path: `remote.${name}.url`, value: url });
    return;
  }
  await git.addRemote({ fs, dir, remote: name, url });
}

async function headCommit(dir, ref = "HEAD") {
  try {
    return await git.resolveRef({ fs, gitdir: join(dir, ".git"), ref });
  } catch {
    return undefined;
  }
}

// ── 本地远端 ───────────────────────────────────────────────────────────────
// isomorphic-git 的远端只认 HTTP(S)。但它读写的就是一个普通的 .git 目录，所以另一个目录也能当远端：
// 把对象复制过去、把引用写上，就是拉取和推送的全部内容。测试靠它（不联网就能走通克隆、拉、合并、推），
// 手机上两个目录之间的仓库也用得上。

/**
 * 地址指向本地仓库时返回它的 .git 目录：file:// 地址或纯路径，目录里有 .git（普通仓库）或者本身就是 .git（裸仓库）。
 * 返回 null 表示这不是本地地址（是 HTTP 这类远端）；返回 undefined 表示是本地地址但找不到那个仓库。
 */
export function localGitDir(url, cwd = process.cwd()) {
  let path = "";
  if (/^file:\/\//i.test(url)) {
    try { path = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return null;
  else path = resolve(cwd, url);
  const plain = join(path, ".git");
  if (existsSync(plain) && statSync(plain).isDirectory()) return plain;
  if (existsSync(join(path, "HEAD")) && existsSync(join(path, "objects"))) return path;
  return undefined;
}

/** 一个 .git 目录里的全部引用：散着的文件和 packed-refs 一起读。{ "refs/heads/main": 提交号 } */
function readLocalRefs(gitdir) {
  const refs = new Map();
  const packed = join(gitdir, "packed-refs");
  if (existsSync(packed)) {
    for (const line of readFileSync(packed, "utf8").split("\n")) {
      const match = /^([0-9a-f]{40,64}) (\S+)$/.exec(line.trim());
      if (match && !match[2].endsWith("^{}")) refs.set(match[2], match[1]);
    }
  }
  const walk = (relative) => {
    for (const entry of readdirSync(join(gitdir, relative), { withFileTypes: true })) {
      const name = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(name);
      else {
        const value = readFileSync(join(gitdir, name), "utf8").trim();
        if (/^[0-9a-f]{40,64}$/.test(value)) refs.set(name, value);
      }
    }
  };
  if (existsSync(join(gitdir, "refs"))) walk("refs");
  return refs;
}

/** 本地仓库默认在哪个分支上（它的 HEAD 指向的分支）。 */
function localHead(gitdir) {
  try {
    const match = /^ref: refs\/heads\/(\S+)$/.exec(readFileSync(join(gitdir, "HEAD"), "utf8").trim());
    return match ? match[1] : undefined;
  } catch {
    return undefined;
  }
}

/** 把对象（散的和打包的）从 [from] 复制到 [to]，已有的不覆盖。浅克隆带过来的 shallow 文件也带上。 */
function copyObjects(from, to) {
  mkdirSync(join(to, "objects"), { recursive: true });
  for (const entry of readdirSync(join(from, "objects"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const source = join(from, "objects", entry.name);
    const target = join(to, "objects", entry.name);
    if (entry.name === "pack") {
      mkdirSync(target, { recursive: true });
      for (const name of readdirSync(source)) {
        if (/\.(pack|idx|rev|bitmap|keep)$/.test(name) && !existsSync(join(target, name))) copyFileSync(join(source, name), join(target, name));
      }
    } else if (/^[0-9a-f]{2}$/.test(entry.name)) {
      mkdirSync(target, { recursive: true });
      for (const name of readdirSync(source)) {
        if (/^[0-9a-f]{38,62}$/.test(name) && !existsSync(join(target, name))) copyFileSync(join(source, name), join(target, name));
      }
    }
  }
  if (existsSync(join(from, "shallow")) && !existsSync(join(to, "shallow"))) copyFileSync(join(from, "shallow"), join(to, "shallow"));
}

function writeLocalRef(gitdir, ref, oid) {
  mkdirSync(dirname(join(gitdir, ref)), { recursive: true });
  writeFileSync(join(gitdir, ref), `${oid}\n`);
}

function noSuchLocal(address) {
  return new GitError(`找不到本地的仓库「${address}」（目录里要有 .git，或者它本身是个裸仓库）。`);
}

async function cloneLocal(address, target, branch) {
  const source = localGitDir(address);
  if (!source) throw noSuchLocal(address);
  const head = branch || localHead(source) || "main";
  await git.init({ fs, dir: target, defaultBranch: head });
  const gitdir = join(target, ".git");
  copyObjects(source, gitdir);
  const refs = readLocalRefs(source);
  for (const [ref, oid] of refs) {
    if (ref.startsWith("refs/heads/")) writeLocalRef(gitdir, `refs/remotes/origin/${ref.slice("refs/heads/".length)}`, oid);
  }
  const headOid = refs.get(`refs/heads/${head}`);
  if (headOid) {
    writeLocalRef(gitdir, `refs/heads/${head}`, headOid);
    await git.checkout({ fs, dir: target, ref: head });
  }
  await git.addRemote({ fs, dir: target, remote: "origin", url: address });
  return headOid;
}

async function fetchLocal(dir, address, name, branch) {
  const source = localGitDir(address);
  if (!source) throw noSuchLocal(address);
  copyObjects(source, join(dir, ".git"));
  const refs = readLocalRefs(source);
  for (const [ref, oid] of refs) {
    const shortName = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
    if (shortName && (!branch || shortName === branch)) writeLocalRef(join(dir, ".git"), `refs/remotes/${name}/${shortName}`, oid);
  }
}

async function pushLocal(dir, address, refName) {
  const target = localGitDir(address);
  if (!target) throw noSuchLocal(address);
  const oid = await headCommit(dir, `refs/heads/${refName}`);
  copyObjects(join(dir, ".git"), target);
  const current = readLocalRefs(target).get(`refs/heads/${refName}`);
  if (current && current !== oid) {
    const fastForward = await git.isDescendent({ fs, gitdir: target, oid, ancestor: current }).catch(() => false);
    if (!fastForward) throw rejected();
  }
  writeLocalRef(target, `refs/heads/${refName}`, oid);
}

function rejected() {
  return new GitError("远端拒绝了这次推送：远端上有本地没有的提交（别人推过，或者这个仓库不是最新的）。先用 git_pull 拿下来、有冲突就先解决，再 git_push。");
}

// ── 各个操作 ───────────────────────────────────────────────────────────────

export async function init({ path, branch, remoteUrl }) {
  const dir = repoDir(given(path) ? path : ".", process.cwd());
  await git.init({ fs, dir, defaultBranch: given(branch) ? String(branch) : "main" });
  const lines = [`已在「${dir}」初始化仓库，默认分支 ${given(branch) ? String(branch) : "main"}。`];
  if (given(remoteUrl)) {
    await setRemote(dir, "origin", String(remoteUrl).trim());
    lines.push(`远端 origin：${String(remoteUrl).trim()}`);
  }
  lines.push("下一步：写点东西，用 git_commit 提交；要放到 GitHub / Gitee 上用 git_push（需要先保存凭据）。");
  return lines.join("\n");
}

export async function status({ path }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const branch = await currentBranch(dir);
  const list = await changes(dir);
  const lines = [`分支：${branch || "HEAD（不在任何分支上）"}`];
  const remoteList = await remotes(dir);
  if (remoteList.length > 0) lines.push(`远端：${remoteList.map((item) => `${item.remote} ${item.url}`).join("；")}`);
  if ((await headCommit(dir)) === undefined) lines.push("还没有提交过。");
  if (list.length === 0) return [...lines, "工作区是干净的（没有要提交的改动）。"].join("\n");
  const shown = list.slice(0, 200);
  lines.push(`改动 ${list.length} 处：`);
  for (const change of shown) lines.push(`  ${change.code}  ${change.text}  ${change.file}`);
  if (list.length > shown.length) lines.push(`…还有 ${list.length - shown.length} 处没列出来。`);
  if (list.some((change) => [" M", " D", "MM", "AM", "??"].includes(change.code))) lines.push("直接 git_commit 会把上面这些改动全部放进一次提交（用 files 可以只提交其中几个）。");
  if (existsSync(join(dir, ".git", MERGE_FILE))) lines.push("有一次合并停在冲突上：改好带冲突标记的文件，再 git_commit 就是合并提交；想放弃用 git_pull 的 abort=true。");
  return lines.join("\n");
}

/** 一个文件相对 HEAD 的内容；HEAD 里没有（或读不到）返回 null。 */
async function headText(dir, file) {
  const oid = await headCommit(dir);
  if (oid === undefined) return null;
  try {
    const result = await git.readBlob({ fs, gitdir: join(dir, ".git"), oid, filepath: file });
    return Buffer.from(result.blob).toString("utf8");
  } catch {
    return null;
  }
}

export async function fileDiff(dir, file) {
  const before = await headText(dir, file);
  let after = null;
  try {
    after = readFileSync(join(dir, file), "utf8");
  } catch {
    after = null; // 工作区里已经没有这个文件
  }
  const oldText = before ?? "";
  const newText = after ?? "";
  if (before !== null && after !== null && oldText === newText) return "";
  if (oldText.includes("\0") || newText.includes("\0")) return `「${file}」是二进制文件，内容变了（这里不显示差异）。`;
  const bytes = Buffer.byteLength(oldText) + Buffer.byteLength(newText);
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  if (bytes > DIFF_MAX_FILE_BYTES || oldLines.length > 5000 || newLines.length > 5000) return `「${file}」太大或太长，这里不显示差异（可以先读文件本身）。`;
  return unifiedDiff(oldLines, newLines, { file, aEndsWithNewline: oldText.endsWith("\n"), bEndsWithNewline: newText.endsWith("\n") }).join("\n");
}

export async function diff({ path, file, maxChars }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.min(maxChars, DIFF_MAX_CHARS) : DIFF_MAX_CHARS;
  const files = given(file) ? [String(file)] : (await changes(dir)).map((change) => change.file);
  const parts = [];
  let used = 0;
  for (const name of files) {
    const text = await fileDiff(dir, name);
    if (text === "") continue;
    if (used + text.length > limit) {
      parts.push("…（差异太长，后面的没显示；要看某一个文件就把 file 写成它的路径）");
      break;
    }
    parts.push(text);
    used += text.length;
  }
  if (parts.length === 0) return "没有差异。";
  return [(given(file) ? `「${file}」` : "工作区") + "相对 HEAD 的差异：", ...parts].join("\n");
}

function commitLine(entry) {
  return `${short(entry.oid)}  ${when(entry.commit.author.timestamp)}  ${entry.commit.author.name}  ${firstLine(entry.commit.message)}`;
}

export async function log({ path, ref, depth, file }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const options = { fs, dir, depth: count(depth, 20, 200) };
  if (given(ref)) options.ref = String(ref);
  if (given(file)) options.filepath = String(file);
  let commits;
  try {
    commits = await git.log(options);
  } catch (error) {
    if (error?.name === "NotFoundError" || error?.code === "NotFoundError") return given(ref) ? `没有「${ref}」这个引用，或者它下面还没有提交。` : "还没有提交。写点东西之后用 git_commit。";
    throw friendly(error, "读提交记录");
  }
  if (commits.length === 0) return given(file) ? `「${file}」还没有提交过。` : "还没有提交。";
  return commits.map(commitLine).join("\n");
}

function count(value, fallback, max) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
}

export async function commit({ path, message, files, author }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const merge = readJson(join(dir, ".git", MERGE_FILE));
  if (!given(message) && !merge) throw new GitError("提交要写说明（message）。");
  const first = (await headCommit(dir)) === undefined; // 这个仓库的第一次提交：署名用默认的那件事只在这一次说
  try {
    const plan = stagingPlan(await changes(dir), Array.isArray(files) ? files.map(String) : undefined);
    for (const file of plan.remove) await git.remove({ fs, dir, filepath: file });
    for (const file of plan.add) await git.add({ fs, dir, filepath: file });
  } catch (error) {
    throw friendly(error, "把改动放进暂存区");
  }
  // isomorphic-git 在没有改动的时候也会照常生成一个空提交：这里自己拦住。
  // 暂存区和 HEAD 不一样的（stage 不是 1）才算有东西可提交。
  if (!merge && !(await changes(dir)).some((change) => change.stage !== 1)) {
    throw new GitError("没有可提交的改动。先改点东西，或者用 git_status 看看。");
  }
  const options = { fs, dir, message: given(message) ? String(message) : merge.message, author: await identity(dir, author) };
  if (merge) options.parent = [merge.ours, merge.theirs];
  let oid;
  try {
    oid = await git.commit(options);
  } catch (error) {
    const text = messageOf(error);
    if (/nothing to commit|no changes|empty/i.test(text)) throw new GitError("没有可提交的改动。先改点东西，或者用 git_status 看看。");
    throw friendly(error, "提交");
  }
  if (merge) rmSync(join(dir, ".git", MERGE_FILE), { force: true });
  const lines = [`提交 ${short(oid)}：${firstLine(options.message)}`];
  if (merge) lines.push("这是一次合并提交（两个分支的历史都接上了）。");
  if (first && options.author.name === DEFAULT_IDENTITY.name && options.author.email === DEFAULT_IDENTITY.email) {
    lines.push(`署名用的是默认的「${DEFAULT_IDENTITY.name} <${DEFAULT_IDENTITY.email}>」。要换成用户自己的，把名字和邮箱写进 ${IDENTITY_FILE}（{"name": "…", "email": "…"}）。`);
  }
  const left = (await changes(dir)).length;
  if (left > 0) lines.push(`工作区里还有 ${left} 处改动没进这次提交（用 git_status 看）。`);
  return lines.join("\n");
}

export async function branchTool({ path, action, name, from }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const what = given(action) ? String(action) : given(name) ? "create" : "list";
  if (what === "list") {
    // 列出来的顺序每次都要一样（isomorphic-git 给的顺序取决于文件系统）。
    const local = (await git.listBranches({ fs, dir })).sort();
    let origin = [];
    try { origin = (await git.listBranches({ fs, dir, remote: "origin" })).sort(); } catch {}
    const current = await currentBranch(dir);
    const lines = [`当前：${current || "HEAD（不在任何分支上）"}`];
    lines.push(local.length > 0 ? `本地分支：${local.map((item) => (item === current ? `* ${item}` : item)).join("、")}` : "本地分支：（还没有）");
    if (origin.length > 0) lines.push(`远端 origin 上的分支：${origin.join("、")}`);
    return lines.join("\n");
  }
  if (!given(name)) throw new GitError("要新建、切换或删除分支，把 name 写成分支名。");
  const ref = String(name);
  if (what === "create") {
    const base = given(from) ? String(from) : "HEAD";
    try {
      await git.branch({ fs, dir, ref, object: base });
    } catch (error) {
      throw friendly(error, `新建分支「${ref}」`);
    }
    return `已新建分支「${ref}」（基于 ${base}）。还停在原来的分支上，切过去用 git_branch 的 action=switch。`;
  }
  if (what === "switch") {
    const local = await git.listBranches({ fs, dir });
    try {
      if (!local.includes(ref)) {
        let origin = [];
        try { origin = await git.listBranches({ fs, dir, remote: "origin" }); } catch {}
        if (!origin.includes(ref)) throw new GitError(`没有叫「${ref}」的分支（本地和 origin 上都没有）。先用 git_pull 拉取，或者新建一个。`);
        await git.branch({ fs, dir, ref, object: `origin/${ref}`, checkout: true });
      } else {
        await git.checkout({ fs, dir, ref });
      }
    } catch (error) {
      throw friendly(error, `切换到「${ref}」`);
    }
    return `已切换到「${ref}」。`;
  }
  if (what === "merge") {
    const current = await currentBranch(dir);
    if (!current) throw new GitError("现在不在任何分支上（游离的 HEAD）。先切到要合进去的那个分支。");
    if (ref === current) throw new GitError("不能把分支合进它自己。先切到要合进去的那个分支。");
    try {
      return await mergeInto(dir, current, `refs/heads/${ref}`, `分支「${ref}」`, `Merge branch '${ref}'`);
    } catch (error) {
      throw error instanceof GitError ? error : friendly(error, `合并分支「${ref}」`);
    }
  }
  if (what === "delete") {
    const current = await currentBranch(dir);
    if (current === ref) throw new GitError("不能删当前所在的分支。先切到别的分支。");
    try {
      await git.deleteBranch({ fs, dir, ref: `refs/heads/${ref}` });
    } catch (error) {
      throw friendly(error, `删除分支「${ref}」`);
    }
    return `已删除分支「${ref}」。`;
  }
  throw new GitError(`branch 的 action 只能是 list、create、switch、delete、merge（现在是「${action}」）。`);
}

function repoNameOf(url) {
  const tail = String(url).replace(/\/+$/, "").split(/[/:]/).pop() || "repo";
  return tail.replace(/\.git$/, "") || "repo";
}

export async function clone({ url, dir, depth, branch }) {
  if (!given(url)) throw new GitError("克隆要给仓库地址（url）。");
  const address = String(url).trim();
  const target = given(dir) ? resolve(process.cwd(), String(dir)) : join(process.cwd(), repoNameOf(address));
  if (existsSync(target) && fs.readdirSync(target).length > 0) throw new GitError(`「${target}」已经有东西了。把 dir 写成一个空目录（或不存在的目录）。`);
  if (localGitDir(address) !== null) {
    const local = localGitDir(address);
    if (!local) throw noSuchLocal(address);
    await cloneLocal(address, target, given(branch) ? String(branch) : undefined);
    return `已把本地的「${address}」克隆到「${target}」，当前分支 ${await currentBranch(target)}。`;
  }
  const problem = await probe(address);
  if (problem) throw problem;
  const wanted = Number(depth);
  const options = { fs, http: httpClient, url: address, dir: target, singleBranch: true, ...auth() };
  // 不写 depth 默认只拿最近一次提交（手机上网络慢、空间紧）；depth=0 拿全部历史。
  if (Number.isInteger(wanted) && wanted > 0) options.depth = wanted;
  if (given(branch)) options.ref = String(branch);
  try {
    await withTimeout(git.clone(options), NETWORK_TIMEOUT_MS, "克隆");
  } catch (error) {
    throw friendly(error, "克隆");
  }
  const lines = [`已克隆到「${target}」，当前分支 ${await currentBranch(target)}。`];
  try {
    const commits = await git.log({ fs, dir: target, depth: 100 });
    lines.push(`本地有 ${commits.length}${commits.length === 100 ? "+" : ""} 次提交${options.depth ? `（只拿了最近 ${options.depth} 次；要全部历史把 depth 写成 0）` : ""}，最新的一次：${firstLine(commits[0].commit.message)}`);
  } catch {}
  return lines.join("\n");
}

/** 有没有提交过的文件在工作区里被改了、删了（拉取和合并会动到它们）。 */
async function unsavedTracked(dir) {
  return (await changes(dir)).filter((change) => [" M", " D", "MM", "AM"].includes(change.code));
}

export async function pull({ path, remote, branch, abort }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const name = given(remote) ? String(remote) : "origin";
  if (abort === true) {
    try {
      await git.abortMerge({ fs, dir });
    } catch (error) {
      throw friendly(error, "放弃合并");
    }
    rmSync(join(dir, ".git", MERGE_FILE), { force: true });
    return "已放弃这次合并，回到合并之前的状态。";
  }
  const refName = given(branch) ? String(branch) : await currentBranch(dir);
  if (!refName) throw new GitError("现在不在任何分支上（游离的 HEAD）。把 branch 写成要拉取的分支名。");
  const remoteList = await remotes(dir);
  const target = remoteList.find((item) => item.remote === name);
  if (!target) throw new GitError(`这个仓库没有叫「${name}」的远端。`);
  const problem = await probe(target.url);
  if (problem) throw problem;
  try {
    if (localGitDir(target.url) === null) {
      await withTimeout(git.fetch({ fs, http: httpClient, dir, remote: name, ref: refName, singleBranch: true, ...auth() }), NETWORK_TIMEOUT_MS, "拉取");
    } else {
      await fetchLocal(dir, target.url, name, refName);
    }
  } catch (error) {
    throw error instanceof GitError ? error : friendly(error, "拉取");
  }
  const remoteOid = await headCommit(dir, `refs/remotes/${name}/${refName}`);
  if (remoteOid === undefined) throw new GitError(`远端 ${name} 上没有「${refName}」这个分支。本地还没推过的话用 git_push；要拉别的分支把 branch 写成它的名字。`);
  const localOid = await headCommit(dir, `refs/heads/${refName}`);
  if (localOid === remoteOid) return `「${refName}」已经是最新（${short(remoteOid)}）。`;
  if (localOid !== undefined && (await git.isDescendent({ fs, dir, oid: localOid, ancestor: remoteOid }))) {
    return `本地比远端新：远端的提交本地都有，没有要拉的。要发布用 git_push。`;
  }
  return mergeInto(dir, refName, `refs/remotes/${name}/${refName}`, `远端的「${refName}」`, `Merge remote-tracking branch '${name}/${refName}'`);
}

/**
 * 把 [theirsRef] 指的提交合进本地的 [branch]：能快进就快进，分叉了就三方合并，有冲突就把文件列出来
 * （同时把这次合并记在 .git 里，解决之后 git_commit 会生成有两个父提交的合并提交）。拉取和「合并本地分支」都走这里。
 */
async function mergeInto(dir, branch, theirsRef, label, message) {
  const localOid = await headCommit(dir, `refs/heads/${branch}`);
  const theirsOid = await headCommit(dir, theirsRef);
  if (theirsOid === undefined) throw new GitError(`找不到${label}的提交。`);
  if (localOid === theirsOid) return `两边已经一样（${short(theirsOid)}），没有要合并的。`;
  if (localOid !== undefined && (await git.isDescendent({ fs, dir, oid: localOid, ancestor: theirsOid }))) {
    return `${label}的提交本地都有，没有要合并的。`;
  }
  const unsaved = await unsavedTracked(dir);
  if (unsaved.length > 0) {
    throw new GitError(
      `工作区里有 ${unsaved.length} 处还没提交的改动（${unsaved.slice(0, 5).map((change) => change.file).join("、")}），合并会动到它们。先 git_commit，或者先处理掉这些改动。`,
    );
  }
  if (localOid === undefined || (await git.isDescendent({ fs, dir, oid: theirsOid, ancestor: localOid }))) {
    try {
      if (localOid === undefined) {
        // 本地这个分支还没有提交：直接指到对方的提交上，再把文件拿出来。
        writeLocalRef(join(dir, ".git"), `refs/heads/${branch}`, theirsOid);
        await git.checkout({ fs, dir, ref: branch });
      } else {
        // 用「只允许快进的合并」来做：对象都在本地，不用再连远端（isomorphic-git 的 fastForward 会自己再拉一遍）。
        await git.merge({ fs, dir, ours: `refs/heads/${branch}`, theirs: theirsRef, fastOnly: true, author: await identity(dir) });
        // 合并只挪分支和暂存区，不动工作区里的文件（2026-12-06 实测）：要再检出一次文件才跟着变。
        await git.checkout({ fs, dir, ref: branch });
      }
    } catch (error) {
      throw friendly(error, "快进");
    }
    const entry = await git.log({ fs, dir, ref: `refs/heads/${branch}`, depth: 1 });
    return `已快进到${label}（${short(theirsOid)}）：${firstLine(entry[0].commit.message)}`;
  }
  // 两边各有对方没有的提交：三方合并。有冲突时 isomorphic-git 会把冲突标记写进文件，然后抛 MergeConflictError
  // （不管 abortOnConflict 是什么），所以冲突要从错误里取。
  let result;
  try {
    result = await git.merge({ fs, dir, ours: `refs/heads/${branch}`, theirs: theirsRef, abortOnConflict: false, message, author: await identity(dir) });
  } catch (error) {
    if (error?.name !== "MergeConflictError") throw friendly(error, "合并");
    const unmerged = error.filepaths ?? error.data?.filepaths ?? [];
    writeMerge(dir, { ours: localOid, theirs: theirsOid, message });
    return [
      `合并有冲突：${unmerged.length} 个文件两边都改了同一处——${unmerged.slice(0, 20).join("、")}。`,
      "这些文件里已经写进了冲突标记（<<<<<<< 到 ======= 是当前分支这边的，======= 到 >>>>>>> 是对方的）。处理办法二选一：",
      "1. 读完文件、按用户的意见改好，再 git_commit（会自动生成合并提交）；",
      "2. 不要这次合并：git_pull 的 abort=true。",
    ].join("\n");
  }
  // 合并只挪分支和暂存区，不动工作区里的文件：再检出一次，文件才是合并之后的。
  try {
    await git.checkout({ fs, dir, ref: branch });
  } catch (error) {
    throw friendly(error, "合并之后更新文件");
  }
  return `已合并${label}，生成了一次合并提交 ${short(result?.oid ?? (await headCommit(dir, `refs/heads/${branch}`)))}。`;
}

function writeMerge(dir, info) {
  fs.writeFileSync(join(dir, ".git", MERGE_FILE), JSON.stringify(info));
}

export async function push({ path, remote, branch, remoteUrl }) {
  const dir = repoDir(path);
  requireRepo(dir);
  const name = given(remote) ? String(remote) : "origin";
  if (given(remoteUrl)) await setRemote(dir, name, String(remoteUrl).trim());
  const target = (await remotes(dir)).find((item) => item.remote === name);
  if (!target) throw new GitError(`这个仓库没有叫「${name}」的远端。把 remoteUrl 写成仓库地址（HTTPS）。`);
  const refName = given(branch) ? String(branch) : await currentBranch(dir);
  if (!refName) throw new GitError("现在不在任何分支上（游离的 HEAD）。把 branch 写成要推送的分支名。");
  if (existsSync(join(dir, ".git", MERGE_FILE))) throw new GitError("有一次合并还停在冲突上，先解决并提交（git_commit），或者放弃它（git_pull 的 abort=true）。");
  if ((await headCommit(dir, `refs/heads/${refName}`)) === undefined) throw new GitError(`「${refName}」上还没有提交。先 git_commit。`);
  if (/^https?:\/\//i.test(target.url) && !credentialsFor(target.url)) throw new GitError(missingCredentials(hostOf(target.url).hostname));
  const problem = await probe(target.url);
  if (problem) throw problem;
  try {
    if (localGitDir(target.url) === null) {
      await withTimeout(
        git.push({ fs, http: httpClient, dir, remote: name, ref: `refs/heads/${refName}`, ...auth() }),
        NETWORK_TIMEOUT_MS,
        "推送",
      );
    } else {
      await pushLocal(dir, target.url, refName);
    }
  } catch (error) {
    throw error instanceof GitError ? error : friendly(error, "推送");
  }
  return `已把「${refName}」推到 ${name}（${target.url}），最新提交 ${short(await headCommit(dir, `refs/heads/${refName}`))}。`;
}

// ── 工具清单 ───────────────────────────────────────────────────────────────

const PATH = { type: "string", description: "仓库目录，绝对路径（不给就是当前目录所在的仓库）" };

export const TOOLS = [
  {
    name: "git_init",
    description: "把一个目录变成 git 仓库（默认分支 main），可以同时登记远端地址。",
    inputSchema: {
      type: "object",
      properties: { path: PATH, branch: { type: "string", description: "默认分支名，默认 main" }, remoteUrl: { type: "string", description: "远端地址（GitHub / Gitee 的 HTTPS 地址），写了就登记为 origin" } },
    },
  },
  {
    name: "git_status",
    description: "仓库当前的分支和改动（哪些文件新增、修改、删除，暂存了没有）。",
    inputSchema: { type: "object", properties: { path: PATH } },
  },
  {
    name: "git_diff",
    description: "工作区的文件相对最近一次提交改了什么（逐行的差异）。看自己刚才的改动、准备提交之前检查时用。",
    inputSchema: { type: "object", properties: { path: PATH, file: { type: "string", description: "只看这一个文件" }, maxChars: { type: "number", description: "最多返回多少字，默认 20000" } } },
  },
  {
    name: "git_log",
    description: "提交记录：编号、时间、作者、说明（每个提交一行）。",
    inputSchema: { type: "object", properties: { path: PATH, ref: { type: "string", description: "从哪个分支或提交看，默认 HEAD" }, depth: { type: "number", description: "看最近多少次，默认 20" }, file: { type: "string", description: "只看改过这一个文件的提交" } } },
  },
  {
    name: "git_commit",
    description: "把改动放进一次提交。不给 files 就是全部改动；合并有冲突时，改好文件后用它完成合并提交。",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        message: { type: "string", description: "提交说明" },
        files: { type: "array", items: { type: "string" }, description: "只提交这几个文件（相对仓库的路径）" },
        author: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } }, description: "署名；不给就用用户配置的或默认的" },
      },
      required: ["path", "message"],
    },
  },
  {
    name: "git_branch",
    description: "分支：列出（list）、新建（create）、切换（switch）、删除（delete）、把另一个分支合进当前分支（merge）。",
    inputSchema: {
      type: "object",
      properties: { path: PATH, action: { type: "string", enum: ["list", "create", "switch", "delete", "merge"] }, name: { type: "string", description: "分支名" }, from: { type: "string", description: "新建时基于哪个分支或提交，默认 HEAD" } },
    },
  },
  {
    name: "git_clone",
    description: "把一个远端仓库复制到本地（HTTPS 地址，公开仓库不用凭据）。默认只拿最近一次提交，要全部历史把 depth 写成 0。",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "仓库地址" }, dir: { type: "string", description: "放到哪个目录（不给就是当前目录下按仓库名建一个）" }, depth: { type: "number", description: "拿最近多少次提交；默认 1，0 是全部" }, branch: { type: "string", description: "只要哪个分支（默认是远端的主分支）" } },
      required: ["url"],
    },
  },
  {
    name: "git_pull",
    description: "把远端的提交拿下来：能快进就快进，分叉了就合并；有冲突会列出冲突的文件（解决后用 git_commit，放弃用 abort）。",
    inputSchema: {
      type: "object",
      properties: { path: PATH, remote: { type: "string", description: "默认 origin" }, branch: { type: "string", description: "默认是当前分支" }, abort: { type: "boolean", description: "true：放弃停在冲突上的那次合并" } },
    },
  },
  {
    name: "git_push",
    description: "把本地的提交推到远端（GitHub / Gitee 等）。需要先保存这个主机的凭据。用户会看到确认提示。",
    inputSchema: {
      type: "object",
      properties: { path: PATH, remote: { type: "string", description: "默认 origin" }, branch: { type: "string", description: "默认是当前分支" }, remoteUrl: { type: "string", description: "远端地址（HTTPS）；远端还不存在时就登记上" } },
    },
  },
];

/** 不用用户确认就可以调的 git 工具；git_push 不在其中（推到远端是对外的动作，要用户确认）。 */
export const AUTO_APPROVED = TOOLS.map((tool) => tool.name).filter((name) => name !== "git_push");

const HANDLERS = { git_init: init, git_status: status, git_diff: diff, git_log: log, git_commit: commit, git_branch: branchTool, git_clone: clone, git_pull: pull, git_push: push };

/** 执行一个工具，返回给模型看的文字。出错抛 GitError。 */
export async function run(name, args = {}) {
  const handler = HANDLERS[name];
  if (!handler) throw new GitError(`没有叫「${name}」的 git 工具。`);
  // ZCODE_GIT_TRACE=1：把每次调用的参数和结果写到标准错误（排查用；手机上标准错误没人收，所以平时没有任何输出）。
  if (process.env.ZCODE_GIT_TRACE === "1") process.stderr.write(`git ${name} ${JSON.stringify(args)}\n`);
  return withTimeout(Promise.resolve().then(() => handler(args)), NETWORK_TIMEOUT_MS + 60_000, `git_${name.replace("git_", "")}`)
    .then((text) => {
      if (process.env.ZCODE_GIT_TRACE === "1") process.stderr.write(`  -> ${String(text).slice(0, 200)}\n`);
      return text;
    })
    .catch((error) => {
      if (process.env.ZCODE_GIT_TRACE === "1") process.stderr.write(`  !! ${error && error.message}\n`);
      throw error instanceof GitError ? error : friendly(error, "git " + name.replace("git_", ""));
    });
}
