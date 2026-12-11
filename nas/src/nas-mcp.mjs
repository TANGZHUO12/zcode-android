// 涂鸦zcode 的 NAS 工具站（实测版）。
//
// 跑在 NAS 上一个空的 Linux 容器里，只做一件事：让手机上的模型能在这里跑命令、读写临时文件。
// 不连大模型、不碰手机上的东西、只认一把钥匙（NAS_TOKEN）。
//
// 用户定的几条规矩（2026-12-08）：
//
//  · **只算不存**：不挂 NAS 上的任何文件夹。任务文件在容器的临时目录里，用完自动清；工程的家永远在手机上。
//  · **让着 NAS 上别的活**（放电影、存照片）：CPU、内存的硬上限和「抢 CPU 时排最后」写在 compose.yaml 里；
//    这里管的是同时最多跑几个任务、排队、传文件的名额、手机长时间不来就把它起的任务停掉。
//  · **并发任务互不影响**：一个任务（连同它派生的子任务）一个独立目录，别的任务看不到、命令里也动不了；
//    清理由这里按目录自动做，不让模型动手（不然任务 A 一收尾就把任务 B 正在用的文件删了）。
//  · **排队要让模型知道**：没有空位时不干等，马上回一句「排队中，前面还有几个」，由模型决定是改在手机上做还是等。
//  · **装的工具会过期**：最后一次使用之后再留一段时间（默认 24 小时），到点自动清空、回到空盒子；
//    下次要用，模型照着「上次装过什么」的记录一条命令装回来。
//  · **地基要稳**（用户：「环境它不能出点问题就崩了」）：盒子第一次启动时记一份「底账」，装坏了可以照着它重置回去；
//    重置只靠 Node 自己（不依赖 apt、tar——它们可能正是坏掉的那个），底账不可靠时宁可不清也绝不动文件；
//    有「体检」能力，告诉模型盒子是好、有小毛病、要重置、还是要重建；内存或磁盘吃紧时不放新任务出来。
//
// 开发：改这个文件 → node build.mjs（打包成零依赖的一个文件）→ node local-check.mjs（本机验证）。
import { createServer } from "node:http";
import { connect } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, readdirSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { promises as fs } from "node:fs";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
// 完整版说明书（给支持 instructions 的客户端看的；由 build.mjs 从 skill/ 里的两份生成）。
import { GUIDE_NECESSARY, GUIDE_STRONG } from "./generated-guide.mjs";

// ── 配置（都能用环境变量改）──────────────────────────────────────────────────
const PORT = Number(process.env.NAS_PORT || 8787);
const VERSION = "0.3.0-test";
const WORK = path.resolve(process.env.NAS_WORK || "/work");
/** 启动后这么多分钟内，网页上能看到钥匙；0 = 永不显示。配好一次之后钥匙就不该再出现在任何页面上。 */
const KEY_PAGE_MINUTES = Number(process.env.NAS_KEY_PAGE_MINUTES ?? 10);
/** 所有任务的临时文件加起来的上限（MB）。超过就不接新任务，免得把 NAS 的磁盘占满。 */
const TASK_QUOTA_MB = Number(process.env.NAS_TASK_QUOTA_MB || 4096);

// 让着 NAS：名额
/** 同时最多跑几个任务。 */
const MAX_JOBS = Number(process.env.NAS_MAX_JOBS || 2);
/** 最多让几个任务排队；再多的不接，直接让模型改在手机上做。 */
const MAX_QUEUE = Number(process.env.NAS_MAX_QUEUE || 8);
/** 排队多久没排上就作废。 */
const QUEUE_TIMEOUT_MS = Number(process.env.NAS_QUEUE_TIMEOUT_SEC || 600) * 1000;
/** 同时最多传几个文件（传文件也占 NAS 的磁盘和网络，看电影的别被抢）。 */
const MAX_TRANSFERS = Number(process.env.NAS_MAX_TRANSFERS || 2);
/**
 * 传文件的限速（MB/秒）。默认 0 = 不限速：各地网速差别很大，不替用户定一个数。
 * 想给看电影、备份留带宽的人，自己设一个（NAS_MAX_TRANSFER_MBPS=20 就是每秒 20 MB）。
 */
const MAX_TRANSFER_MBPS = Number(process.env.NAS_MAX_TRANSFER_MBPS || 0);
/** 手机这么久（分钟）没来联系过，就把它起的任务停掉：多半是任务早结束了、用户也走了。 */
const IDLE_STOP_MINUTES = Number(process.env.NAS_IDLE_STOP_MINUTES || 60);

// 工具的保质期
/** 装的工具在最后一次使用之后保留多久（小时），到点自动清空、回到空盒子。0 = 不自动清。 */
const TOOL_TTL_HOURS = Number(process.env.NAS_TOOL_TTL_HOURS ?? 24);
/** 装的工具加起来超过这么多（MB），空闲时提前清空。0 = 不看体积。 */
const TOOL_QUOTA_MB = Number(process.env.NAS_TOOL_QUOTA_MB || 8000);
/** 一个任务的目录闲置多久（小时）后自动删掉。 */
const SPACE_IDLE_HOURS = Number(process.env.NAS_SPACE_IDLE_HOURS || 6);

/**
 * 「系统」的根目录和「底账」放的地方。容器里就是默认值；本机验证时指到临时目录去。
 * 清空工具会删系统里的文件，所以只在容器里（或者显式指了 NAS_SYSTEM_ROOT）才允许——免得在别的系统上误删。
 */
const SYSTEM_ROOT = path.resolve(process.env.NAS_SYSTEM_ROOT || "/");
const STATE_DIR = path.resolve(process.env.NAS_STATE_DIR || "/var/lib/zcode-nas");
const CLEAN_ALLOWED = process.env.NAS_SYSTEM_ROOT !== undefined || inContainer();
const BASELINE_DIR = path.join(STATE_DIR, "baseline");
/** 底账的格式版本：工具站升级时如果改了底账的记法，旧底账就不能再拿来清空（宁可不清，也不能删错）。 */
const BASELINE_VERSION = 3;
/** 重置时「拷回去」的几个目录：系统设置、包的数据库、安装时的问答记录。用 Node 自己拷，不依赖别的程序。 */
const STATE_COPY_DIRS = ["etc", "var/lib/dpkg", "var/cache/debconf"];
/** 拷回去时不覆盖的：Docker 自己管的三个文件，和 dpkg 的锁文件。 */
const LIVE_KEEP = new Set([
    "etc/hosts", "etc/hostname", "etc/resolv.conf",
    "var/lib/dpkg/lock", "var/lib/dpkg/lock-frontend", "var/lib/dpkg/lock-old",
    "var/lib/dpkg/triggers/Lock", "var/lib/dpkg/triggers/Unincorp",
]);
/** 这些要是没了，盒子里的活基本干不了，而且工具站自己也没法把它们补回来——只能重建盒子。 */
const CRITICAL_FILES = ["/bin/bash", "/bin/sh", "/usr/bin/env", "/bin/ls", "/bin/cp", "/bin/rm", "/bin/mkdir", "/usr/bin/du", "/usr/bin/find", "/usr/bin/tar"];
/** 这些地方不记底账、清空时也不碰：伪文件系统、临时目录。 */
const SKIP_NAMES = ["proc", "sys", "dev", "run", "tmp", "mnt", "media"];

const RUN_DEFAULT_SEC = 120;
const RUN_MAX_SEC = 900;
const BACKGROUND_MAX_HOURS = 24;
/** 单路输出（stdout / stderr）最多回给模型多少字符；超出的部分丢后面，并告诉它一共多少。 */
const OUT_CAP = 30_000;
const WRITE_MAX_BYTES = 512 * 1024;
const READ_MAX_BYTES = 256 * 1024;
const BODY_MAX_BYTES = 8 * 1024 * 1024;
const UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const TICKET_TTL_MS = 10 * 60 * 1000;
const JOB_KEEP_MS = 60 * 60 * 1000;
const HEAVY_DIRS = new Set(["node_modules", ".git", ".npm", ".cache", ".local", "__pycache__", ".venv", "site-packages"]);
const PROBE_TOOLS = [
    "apt-get", "sudo", "bash", "git", "curl", "wget", "gcc", "g++", "make", "cmake", "java", "javac", "kotlinc", "kotlin",
    "gradle", "python3", "pip3", "node", "npm", "pnpm", "go", "rustc", "cargo", "ffmpeg", "pandoc", "zip", "unzip", "tar",
    "jq", "sqlite3", "psql", "mysql",
];


/** 是不是跑在容器里（清空工具、收拾残余进程都只在这里面做）。 */
function inContainer() {
    if (process.platform !== "linux") return false;
    try {
        if (existsSync("/.dockerenv")) return true;
        return /docker|containerd|kubepods|lxc/.test(readFileSync("/proc/1/cgroup", "utf8"));
    } catch {
        return false;
    }
}

// ── 钥匙：工具站自己生成并保管 ──────────────────────────────────────────────
// 不让启动文件带钥匙（发到 GitHub 的文件里就不带任何密钥，用户下载下来直接能跑，一个字都不用改）。
// 做法：启动文件里不写钥匙；工具站第一次启动时自己生成一把 40 位的随机钥匙，存进底账那个目录
// （容器重建会丢，重新生成一把即可——手机上是重新配对一次）。已经设了 NAS_TOKEN 的（比如本机验证、
// 想固定用同一把钥匙的）就照旧用它。
const STATE_DIR_EARLY = path.resolve(process.env.NAS_STATE_DIR || "/var/lib/zcode-nas");
const KEY_FILE = path.join(STATE_DIR_EARLY, "key.txt");
/** 钥匙要不要存盘：指定了存放的地方，或者就在容器里。和「能不能清空工具」是两回事，分开判断。 */
const STATE_PERSIST = process.env.NAS_STATE_DIR !== undefined || inContainer();
let TOKEN = (process.env.NAS_TOKEN || "").trim();
let keySource = "环境变量";
if (TOKEN.length < 16) {
    try {
        const saved = readFileSync(KEY_FILE, "utf8").trim();
        if (saved.length >= 16) { TOKEN = saved; keySource = "盒子里存的那把"; }
    } catch {}
}
async function keepKeyFile() {
    try {
        await fs.mkdir(STATE_DIR_EARLY, { recursive: true });
        await fs.writeFile(KEY_FILE, TOKEN + "\n", { mode: 0o600 });
    } catch (error) {
        console.log("钥匙没能存进盒子的数据文件夹（" + (error.code || error.message) + "）：容器一重建就会换一把，要重新配对一次。");
    }
}
if (TOKEN.length < 16) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    TOKEN = Array.from(randomBytes(40), (byte) => alphabet[byte % alphabet.length]).join("");
    keySource = "新生成的";
    if (STATE_PERSIST) await keepKeyFile();
} else if (keySource === "环境变量" && STATE_PERSIST) {
    // 启动文件里指定了钥匙：也往盒子的数据文件夹里存一份。以后启动文件里不再写它，用的还是同一把，
    // 手机就不用重新配对（配一次长期有效）。
    let saved = "";
    try { saved = readFileSync(KEY_FILE, "utf8").trim(); } catch {}
    if (saved !== TOKEN) { await keepKeyFile(); keySource = "启动文件给的（已经在盒子里存了一份）"; }
}
if (TOKEN.length < 16) {
    console.error("工具站没有启动：没有可用的钥匙（NAS_TOKEN 没设，或短于 16 个字符）。");
    process.exit(2);
}

// ── 启动 ─────────────────────────────────────────────────────────────────────
const startedAt = Date.now();
await resetWorkDir();
if (CLEAN_ALLOWED) await ensureBaseline();
applyDebianMirror();

/** 每次启动把任务文件清空：盒子不是工作区，也不是仓库（装的工具在容器层，不受影响）。 */
async function resetWorkDir() {
    await fs.rm(WORK, { recursive: true, force: true });
    await fs.mkdir(WORK, { recursive: true });
}

/** 把 apt 的下载源换成国内镜像（设了 DEBIAN_MIRROR 才换）。这是配置，不是预装东西。 */
function applyDebianMirror() {
    const mirror = (process.env.DEBIAN_MIRROR || "").trim();
    if (!mirror) return;
    const file = "/etc/apt/sources.list.d/debian.sources";
    try {
        const text = readFileSync(file, "utf8");
        fs.writeFile(file, text.split("deb.debian.org").join(mirror)).catch(() => {});
    } catch {}
}

// ── 进程内的小账本 ───────────────────────────────────────────────────────────
const spaces = new Map();
const jobs = new Map();
/** 排队中的任务，先来后到。 */
const queue = [];
let running = 0;
/** 最近一次带着正确钥匙来的请求。手机长时间不来，就把它起的后台任务停掉。 */
let lastSeen = Date.now();
/** 最近一次有任务跑完的时刻（算「闲置」时用它，免得任务刚跑完就被当成很久没用了）。 */
let lastJobActivity = Date.now();
/** 正在传的文件，给「状态口」看；等名额的排在 transferWaiters 里。 */
const transfers = new Map();
const transferWaiters = [];
/** 取件 / 上传的一次性票据：票据本身就是凭证，10 分钟内有效，用一次作废。 */
const tickets = new Map();
let lastCleanup = readState("last-cleanup.json");
/** 手机设置页拨过来的「工具保留多久」（小时，0 = 不自动清）。没拨过就用 NAS 上的默认值。 */
let toolTtlHours = loadSettings().toolTtlHours ?? TOOL_TTL_HOURS;
let cleaning = false;
let lastSizeCheck = 0;
/** 手机（App）带着钥匙来连过多少次、最近一次是什么时候——配对成没成，从 NAS 这头就看得出来。 */
let mcpRequests = 0;
let lastMcp = null;
/** 磁盘还剩多少（巡检时刷新）；还没量过之前当作不紧。 */
let diskNow = { ok: false, free: 0, total: 0 };

/** 工具是在「处理某个 HTTP 请求」的过程中被调用的；用它在手机上拼出传文件的链接、认出是哪个任务。 */
const currentRequest = new AsyncLocalStorage();

const handler = createMcpHandler(() => buildServer(), {
    onerror: (error) => console.log("mcp:", error && (error.stack || error.message || error)),
});

// ── HTTP 入口 ────────────────────────────────────────────────────────────────
const server = createServer(async (req, res) => {
    try {
        await route(req, res);
    } catch (error) {
        console.log("http:", error && (error.stack || error.message || error));
        if (!res.headersSent) reply(res, 500, { error: "工具站内部出错" });
        else res.end();
    }
});
server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.listen(PORT, () => {
    const keyNote = KEY_PAGE_MINUTES > 0 ? `钥匙只在启动后 ${KEY_PAGE_MINUTES} 分钟内显示在网页上` : "钥匙不显示在网页上（NAS_KEY_PAGE_MINUTES=0）";
    console.log("==========================================================");
    console.log(` 涂鸦zcode · NAS 工具站 已启动   端口 ${PORT}   临时目录 ${WORK}`);
    console.log(` ${keyNote}（钥匙是${keySource}的）。`);
    console.log(` 手机（同一个 Wi-Fi）用浏览器打开： http://<NAS 的 IP>:${PORT}/`);
    console.log(` 同时最多跑 ${MAX_JOBS} 个任务，最多 ${MAX_QUEUE} 个排队；装的工具 ${toolTtlHours > 0 ? `${minutesText(toolTtlHours * 60)}没用就自动清空` : "不自动清空"}。`);
    console.log("==========================================================");
});

async function route(req, res) {
    const url = new URL(req.url, "http://x");
    const pathname = url.pathname;

    if (req.method === "GET" && (pathname === "/" || pathname === "/healthz")) {
        if (pathname === "/healthz") return reply(res, 200, { ok: true });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(keyPage(req));
    }

    // 给 App 认人用的两个小口（不用钥匙）：
    //   /info      「我是工具站、版本多少、现在能不能配对」
    //   /pair-code 配对窗口里，把配对码整块交出去（地址、钥匙、配合方式）。App 拿到它就能自己把配置写好，
    //              用户什么都不用抄。过了窗口就不给（钥匙只在启动后的一小段时间里交出来，怕被家里网络里别的设备拿到）。
    if (req.method === "GET" && pathname === "/info") {
        return reply(res, 200, { service: "zcode-nas", version: VERSION, pairingOpen: pairingOpen(), pairingClosesInMs: pairingClosesInMs() });
    }
    if (req.method === "GET" && pathname === "/pair-code") {
        if (!pairingOpen()) {
            return reply(res, 403, { error: "现在不是配对时间：钥匙只在盒子启动后的一小段时间里交出来。到 NAS 的 Docker 里把 zcode-nas 重启一下，再来。", pairingOpen: false });
        }
        return reply(res, 200, pairingCode(req, new URL(req.url, "http://x").searchParams.get("mode") === "strong" ? "strong" : "necessary"));
    }

    // 取件、上传：认票据，不用钥匙（票据本身就是一次性的钥匙）。
    const ticketMatch = /^\/(dl|ul)\/([A-Za-z0-9_-]{20,})$/.exec(pathname);
    if (ticketMatch) {
        const ticket = tickets.get(ticketMatch[2]);
        tickets.delete(ticketMatch[2]);
        if (!ticket || ticket.expiresAt < Date.now()) return reply(res, 410, { error: "这个链接已经用过或过期了，请重新要一个" });
        if (ticketMatch[1] === "dl" && req.method === "GET") return await sendFile(req, res, ticket.file);
        if (ticketMatch[1] === "ul" && req.method === "PUT") return await receiveFile(req, res, ticket.file);
        return reply(res, 405, { error: "不支持的请求方式" });
    }

    if (!["/mcp", "/status", "/cleanup", "/health", "/repair", "/settings"].includes(pathname)) return reply(res, 404, { error: "没有这个地址（MCP 的是 /mcp）" });

    const token = bearer(req);
    if (!token || !tokenOk(token)) {
        res.setHeader("www-authenticate", "Bearer");
        return reply(res, 401, { error: "钥匙不对。到 NAS 的工具站网页上核对一下，或重新粘贴。" });
    }
    lastSeen = Date.now();
    if (pathname === "/mcp") {
        mcpRequests += 1;
        lastMcp = { at: Date.now(), agent: brief(String(req.headers["user-agent"] || "")) };
    }

    // 给手机界面用的「NAS 现在在干什么」：带着钥匙随时来问，好让用户看得到进度，不至于以为卡住了。
    if (req.method === "GET" && pathname === "/status") return reply(res, 200, snapshot());

    // 手机设置页上的「工具保留多久」：看用 GET，改用 POST（请求体是 JSON，比如 {"toolTtlHours": 24}；0 = 不自动清）。
    if (pathname === "/settings") {
        if (req.method === "GET") return reply(res, 200, settingsView());
        if (req.method === "POST") {
            let wanted;
            try { wanted = JSON.parse((await readAll(req)).toString("utf8") || "{}").toolTtlHours; } catch { wanted = undefined; }
            if (typeof wanted !== "number" || !Number.isInteger(wanted) || wanted < 0 || wanted > 24 * 90) {
                return reply(res, 400, { error: "toolTtlHours 要是 0 到 2160 之间的整数（小时）；0 表示不自动清" });
            }
            await writeState("settings.json", { toolTtlHours: wanted, at: Date.now() });
            toolTtlHours = wanted;
            return reply(res, 200, settingsView());
        }
    }

    // 给手机设置页用的三个：体检（看它健不健康）、修（小修）、重置（回到空盒子）。动手的都是 POST。
    if (req.method === "GET" && pathname === "/health") return reply(res, 200, await doctor());
    if (req.method === "POST" && pathname === "/repair") {
        if (!CLEAN_ALLOWED) return reply(res, 403, { error: "这个环境不允许修" });
        if (running > 0 || queue.length > 0 || transfers.size > 0) return reply(res, 409, { error: "NAS 正忙（有任务在跑、在排队，或者正在传文件），等它空下来再修" });
        return reply(res, 200, await doctor({ fix: true }));
    }
    if (req.method === "POST" && pathname === "/cleanup") {
        if (!CLEAN_ALLOWED) return reply(res, 403, { error: "这个环境不允许重置" });
        const result = await cleanInstalledTools("用户要求重置");
        return reply(res, result.error ? 409 : 200, result);
    }
    if (pathname !== "/mcp") return reply(res, 405, { error: "不支持的请求方式" });
    // 防「换一个域名来敲」的把戏：带了 Origin 就必须和地址栏里的一致。
    if (req.headers.origin && originHost(req.headers.origin) !== String(req.headers.host || "")) {
        return reply(res, 403, { error: "来源不对" });
    }
    if (contentLength(req) > BODY_MAX_BYTES) return reply(res, 413, { error: "请求太大" });

    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readAll(req);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
    }
    const request = new Request(`http://${req.headers.host || "nas"}${req.url}`, { method: req.method, headers, body });
    const response = await currentRequest.run({ req, meta: requestMeta(body) }, () => handler.fetch(request));
    replyResponse(res, response);
}

/**
 * 手机那边每次调用工具都会在请求里带上「这是哪个任务」的标记（session_id，子任务还带派生它的 root_session_id）。
 * 工具站用它给每个任务分独立目录；不带标记的（比如别的客户端）都算同一个任务。
 */
function requestMeta(body) {
    if (!body || body.length === 0) return null;
    try {
        const message = JSON.parse(body.toString("utf8"));
        const params = Array.isArray(message) ? message[0]?.params : message?.params;
        const meta = params?._meta;
        return meta && typeof meta === "object" ? meta : null;
    } catch {
        return null;
    }
}

function bearer(req) {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization || ""));
    return match ? match[1] : null;
}

function tokenOk(token) {
    const a = Buffer.from(token);
    const b = Buffer.from(TOKEN);
    return a.length === b.length && timingSafeEqual(a, b);
}

function originHost(origin) {
    try { return new URL(origin).host; } catch { return ""; }
}

function contentLength(req) {
    return Number(req.headers["content-length"]) || 0;
}

async function readAll(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

function reply(res, status, value) {
    replyResponse(res, new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    }));
}

async function replyResponse(res, response) {
    const body = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(body);
}

function settingsView() {
    // choices 是「小时」：界面那边（NasSection.kt 的 ttlLabel）按 24 / 72 / 168 / 720 判 1 / 3 / 7 / 30 天。
    // 以前写的是 [1, 3, 7, 30]，设置页就显示成「1 小时 / 3 小时…」，选 30 也是 30 小时（2026-12-12 技能梳理时发现）。
    return { toolTtlHours, defaultHours: TOOL_TTL_HOURS, choices: [24, 72, 168, 720, 0] };
}

function loadSettings() {
    const saved = readState("settings.json");
    return Number.isInteger(saved?.toolTtlHours) && saved.toolTtlHours >= 0 ? saved : {};
}

function snapshot() {
    const now = Date.now();
    const queued = queue.filter((job) => job.status === "queued");
    return {
        busy: running > 0 || queued.length > 0,
        running,
        jobs: [...jobs.values()]
            .filter((job) => job.status !== "exited" || now - (job.endedAt || now) < 60_000)
            .map((job) => ({
                id: job.id,
                command: brief(job.command),
                status: job.status,
                position: job.status === "queued" ? queued.indexOf(job) + 1 : 0,
                elapsedMs: job.status === "queued" ? now - job.queuedAt : (job.endedAt || now) - job.startedAt,
                exitCode: job.exitCode,
                // 给界面直接显示的一句话：排队中 / 还在跑 / 退出码几 / 超时被停 / 已停止 / 没执行。
                result: jobResultText(job),
                lastLine: (job.stdout.trim().split("\n").pop() || job.stderr.trim().split("\n").pop() || "").slice(0, 200),
            })),
        transfers: [...transfers.values()].map(({ startedAt, ...transfer }) => ({ ...transfer, elapsedMs: now - startedAt })),
        idleStopInMs: Math.max(0, IDLE_STOP_MINUTES * 60_000 - (now - Math.max(lastSeen, lastJobActivity))),
        limits: { maxJobs: MAX_JOBS, maxQueue: MAX_QUEUE },
        // 手机带着钥匙来连过没有：配对成没成，App 和排查的人从这儿看。
        app: { requests: mcpRequests, lastAgoMs: lastMcp ? now - lastMcp.at : null, lastAgent: lastMcp?.agent ?? null, paired: mcpRequests > 0 },
    };
}

function brief(value) {
    return value.length > 160 ? value.slice(0, 160) + "…" : value;
}

function jobResultText(job) {
    if (job.status === "queued") return "排队中";
    if (job.status === "running") return null;
    if (job.cancelled) return `没有执行（${job.cancelled}）`;
    if (job.timedOut) return "超时被停";
    if (job.stopped) return `已停止（${job.stopped}）`;
    if (job.signal === "SIGKILL") return "被系统强行结束（多半是内存不够）";
    return `退出码 ${job.exitCode}`;
}

// ── 任务空间：一个任务（连同它的子任务）一个目录 ────────────────────────────
function spaceFor(meta) {
    // 子任务 / 工作流派生的调用带的是派生它的顶层任务：它们和父任务共用一个目录。
    const key = String(meta?.root_session_id || meta?.session_id || "default");
    let space = spaces.get(key);
    if (!space) {
        const id = key === "default" ? "default" : "s_" + createHash("sha256").update(key).digest("hex").slice(0, 12);
        space = { key, id, dir: path.join(WORK, id), lastSeen: Date.now(), lastJobEnd: 0, jobs: new Set() };
        spaces.set(key, space);
        fs.mkdir(space.dir, { recursive: true }).catch(() => {});
    }
    space.lastSeen = Date.now();
    return space;
}

function currentSpace() {
    const entry = currentRequest.getStore();
    return entry ? spaceFor(entry.meta) : null;
}

function spaceBusy(space) {
    for (const id of space.jobs) {
        const job = jobs.get(id);
        if (job && job.status !== "exited") return true;
    }
    return false;
}

/**
 * 工具收到的路径一律这样落定：相对路径按**这个任务自己的目录**算；这个任务眼里的 /work 就是它自己的目录
 * （所以写 /work/a.txt 和写 a.txt 是同一个文件，看不到别的任务的）；别的绝对路径原样用
 * （盒子里别的地方也允许碰，比如改 apt 的源）。
 */
function resolvePath(input, space = currentSpace()) {
    const base = space ? space.dir : WORK;
    if (!path.isAbsolute(input)) return path.resolve(base, input);
    if (WORK !== "/work" && (input === "/work" || input.startsWith("/work/"))) {
        input = path.join(WORK, input.slice("/work".length));
    }
    if (space && (input === WORK || input.startsWith(WORK + "/"))) {
        const rest = input.slice(WORK.length).replace(/^\//, "");
        // 写的是自己目录的真实路径就照用；其余的（/work 本身、/work/xxx）都当成自己目录里的。
        return rest === space.id || rest.startsWith(`${space.id}/`) ? input : path.join(base, rest);
    }
    return path.resolve(input);
}

/**
 * 命令正文里的 /work 是所有任务共用的总目录：不许直接动它（不然一个任务一收尾就把别的任务正在用的文件删了）。
 * 只放过「自己目录的真实路径」。要用自己目录，写相对路径或 $NAS_WORK。
 *
 * 这道门防的是误伤（rm -rf /work/*、cat /work/别的任务的文件 这类），不是防存心绕过的沙箱：
 * 命令是以 root 跑的，模型不存心捣乱就够了。
 */
function guardCommand(command, space) {
    // /work 的前面是开头或分隔符，后面不能是字母、数字、点、横线（排除 /workspace、/work.bin 这种）。
    const pattern = /(^|[\s"'`=(;|&])\/work(?=$|[^.\w-])/g;
    for (const match of command.matchAll(pattern)) {
        const after = command.slice(match.index + match[0].length);
        // /work 后面紧跟的第一段子路径；没有就是总目录本身（/work、/work/*）。
        const child = /^\/([\w.-]+)/.exec(after)?.[1];
        if (child && space && child === space.id) continue;
        const mine = space ? `${WORK}/${space.id}` : WORK;
        return "这条命令没有执行：命令里写的 /work 是所有任务共用的总目录，不能直接动它。" +
            `这个任务自己的目录是 ${mine}（命令默认就在这里执行；也可以用环境变量 $NAS_WORK，或者写相对路径）。请改成只动这个目录里的东西。`;
    }
    return null;
}

// ── 取件 / 上传 ──────────────────────────────────────────────────────────────
/** 手机上那头拿到的链接地址：从它这次请求的地址推出来（前面有反向代理时听代理的），也可以用 NAS_PUBLIC_URL 写死。 */
function publicBase(req) {
    if (process.env.NAS_PUBLIC_URL) return process.env.NAS_PUBLIC_URL.replace(/\/+$/, "");
    const header = (name) => String(req.headers[name] || "").split(",")[0].trim();
    return `${header("x-forwarded-proto") || "http"}://${header("x-forwarded-host") || header("host")}`;
}

/**
 * 把一边的数据搬到另一边；设了限速就按限速走（令牌桶：每块都要攒够了「额度」才放行，所以一次来多大的块都不会超速）。
 * 用一个直白的循环而不用流式的 Transform：那种写法里「等下游腾位置」和「等限速额度」会叠在一起，越叠越慢。
 */
async function pacedPump(source, dest) {
    const rate = MAX_TRANSFER_MBPS * 1024 * 1024;
    let allowance = 0;
    let last = Date.now();
    for await (const chunk of source) {
        if (rate > 0) {
            const now = Date.now();
            allowance = Math.min(allowance + ((now - last) / 1000) * rate, rate);
            last = now;
            if (allowance < chunk.length) {
                await sleep(((chunk.length - allowance) / rate) * 1000);
                allowance = 0;
                last = Date.now();
            } else {
                allowance -= chunk.length;
            }
        }
        if (!dest.write(chunk)) await once(dest, "drain");
    }
    dest.end();
}

/** 正在传的文件，给「状态口」看。 */
function beginTransfer(direction, name) {
    const transfer = { id: randomBytes(6).toString("hex"), direction, name, bytes: 0, total: 0, startedAt: Date.now() };
    transfers.set(transfer.id, transfer);
    return {
        count: (chunk) => { transfer.bytes += chunk.length; },
        setTotal: (total) => { transfer.total = total; },
        end: () => { transfers.delete(transfer.id); releaseTransfer(); },
    };
}

/** 传文件的名额：同时最多 MAX_TRANSFERS 个，多的在这里等；等的时候手机那边断开了就不等了。 */
async function acquireTransfer(res) {
    while (transfers.size >= MAX_TRANSFERS) {
        let wake;
        const waiting = new Promise((resolve) => { wake = resolve; transferWaiters.push(wake); });
        const gone = new Promise((resolve) => res.once("close", resolve));
        const outcome = await Promise.race([waiting.then(() => "slot"), gone.then(() => "gone")]);
        if (outcome === "gone") {
            const index = transferWaiters.indexOf(wake);
            if (index >= 0) transferWaiters.splice(index, 1);
            return false;
        }
        if (res.destroyed) return false;
    }
    return !res.destroyed;
}

function releaseTransfer() {
    transferWaiters.shift()?.();
}

async function sendFile(req, res, file) {
    let stat;
    try { stat = await fs.stat(file); } catch { return reply(res, 404, { error: "文件不在了" }); }
    if (!stat.isFile()) return reply(res, 404, { error: "这不是一个文件" });
    if (!(await acquireTransfer(res))) return;
    const progress = beginTransfer("取件", path.basename(file));
    progress.setTotal(stat.size);
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": stat.size, "cache-control": "no-store" });
    const source = createReadStream(file);
    source.on("data", progress.count);
    try {
        await pacedPump(source, res);
    } catch {
        // 手机那边断开了（取消、锁屏断网）：不追究，连接会自己关掉。
        source.destroy();
        res.destroy();
    } finally {
        progress.end();
    }
}

async function receiveFile(req, res, file) {
    if (contentLength(req) > UPLOAD_MAX_BYTES) return reply(res, 413, { error: "文件太大" });
    if (!(await acquireTransfer(res))) return;
    const partial = `${file}.part`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    const progress = beginTransfer("上传", path.basename(file));
    progress.setTotal(contentLength(req));
    const out = createWriteStream(partial);
    try {
        await pacedPump(req, out);
        await finished(out);
        await fs.rename(partial, file);
    } catch {
        out.destroy();
        await fs.rm(partial, { force: true });
        if (!res.headersSent) return reply(res, 500, { error: "没传完，已把收到的一半删掉" });
        return res.destroy();
    } finally {
        progress.end();
    }
    const stat = await fs.stat(file);
    return reply(res, 200, { ok: true, name: path.basename(file), size: stat.size });
}

/** 等写入流真正落盘。 */
function finished(stream) {
    return new Promise((resolve, reject) => stream.on("finish", resolve).on("error", reject));
}

// ── 配对：钥匙怎么交给手机 ──────────────────────────────────────────────────
/** 配对窗口：盒子启动后的一小段时间。钥匙只在这段时间里交出来，怕被家里网络里别的设备拿到。 */
function pairingOpen() {
    return KEY_PAGE_MINUTES > 0 && Date.now() - startedAt < KEY_PAGE_MINUTES * 60_000;
}

function pairingClosesInMs() {
    return pairingOpen() ? KEY_PAGE_MINUTES * 60_000 - (Date.now() - startedAt) : 0;
}

/**
 * 配对码：一整块，地址、钥匙、配合方式都在里面。App 拿到它就能自己把 MCP 配置写好，用户什么都不用抄。
 * 另外给两个现成的：url + headers 是写进 MCP 配置里的两个值；appLink 是在手机上一点就跳进涂鸦zcode 的链接
 * （要 App 认 zcode-nas:// 这个协议才管用）。
 */
function pairingCode(req, mode) {
    const strong = mode === "strong";
    const url = `${publicBase(req)}/mcp`;
    const query = `v=1&u=${encodeURIComponent(url)}&k=${encodeURIComponent(TOKEN)}&m=${strong ? "strong" : "necessary"}`;
    const headers = { Authorization: `Bearer ${TOKEN}` };
    if (strong) headers["X-Nas-Mode"] = "strong";
    return {
        mode: strong ? "strong" : "necessary",
        url,
        headers,
        code: `zcode-nas://pair?${query}`,
        appLink: `intent://pair?${query}#Intent;scheme=zcode-nas;package=com.tangzhuo.zcode.android;end`,
    };
}

function keyPage(req) {
    const open = pairingOpen();
    const closesAt = Date.now() + pairingClosesInMs();
    // App 自己的浏览器打开时带上 ?app=1：页面上直接给一个「连接到涂鸦zcode」的大按钮。
    const forApp = new URL(req.url, "http://x").searchParams.get("app") === "1";
    const block = (label, hint, id) => `
<div class="box"><b>${label}</b>　<span class="muted">${hint}</span><br><code id="${id}"></code><br>
<button onclick="copy('${id}')">复制</button></div>`;
    const hidden = `<div class="box"><b>钥匙现在不显示。</b>它只在盒子启动后的一小段时间里交出来，怕被家里网络里别的设备看到。
<br><br><b>错过了怎么办：</b>到 NAS 的 Docker 里把 zcode-nas 这个容器重启一下，再刷新这个页面。</div>`;
    return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>涂鸦zcode · NAS 工具站</title>
<style>
body{font:17px/1.7 -apple-system,system-ui,sans-serif;margin:0;padding:20px;background:#f6f5f2;color:#222}
h1{font-size:21px;margin:0 0 4px}h2{font-size:16px;margin:18px 0 6px}p{margin:10px 0}.muted{color:#777;font-size:14px}
.box{background:#fff;border:1px solid #ddd;border-radius:12px;padding:14px;margin:12px 0;word-break:break-all}
code{font-size:14px}button{font-size:15px;padding:6px 14px;border-radius:8px;border:1px solid #bbb;background:#fff;margin-top:6px}
.big{font-size:18px;padding:14px 18px;background:#222;color:#fff;border:none;width:100%}
label{display:block;margin:8px 0;cursor:pointer}input{margin-right:8px}
</style></head><body>
<h1>NAS 工具站在运行</h1>
<p class="muted">这台机器只帮手机干活，不存东西。</p>
${open ? `
<p class="muted" id="countdown"></p>
<h2>先选配合方式</h2>
<label><input type="radio" name="tier" value="necessary" checked>必要配合　<span class="muted">能手机就手机，手机做不了才找 NAS</span></label>
<label><input type="radio" name="tier" value="strong">强配合　<span class="muted">NAS 明显更强的活，直接在 NAS 上做</span></label>
${forApp ? `<div class="box"><button class="big" onclick="openApp()">连接到涂鸦zcode</button><p class="muted">点了会跳到涂鸦zcode，配对就完成了。</p></div>` : ""}
${block("配对码", "一整块，地址、钥匙、配合方式都在里面。涂鸦zcode 的「NAS 辅助」设置里，把它粘进配对框就行", "pair")}
<h2>现在这一版 App 的做法（临时）</h2>
<p class="muted">涂鸦zcode → 设置 → MCP 服务器 → 新建：类型选 HTTP；下面两样分别点复制、粘进去。</p>
${block("① 地址", "填到「URL」里", "url") + block("② 请求头", "填到「请求头」里，整段照抄（里面已经带着你选的配合方式）", "hdr")}
<script>
const ADDRESS = ${JSON.stringify(`${publicBase(req)}/mcp`)};
const TOKEN = ${JSON.stringify(TOKEN)};
const CLOSES_AT = ${closesAt};
const WINDOW_MINUTES = ${JSON.stringify(minutesText(KEY_PAGE_MINUTES))};
function render() {
  const checked = document.querySelector('input[name=tier]:checked');
  if (!checked) return;
  const strong = checked.value === 'strong';
  const query = 'v=1&u=' + encodeURIComponent(ADDRESS) + '&k=' + encodeURIComponent(TOKEN) + '&m=' + (strong ? 'strong' : 'necessary');
  const header = { Authorization: 'Bearer ' + TOKEN };
  if (strong) header['X-Nas-Mode'] = 'strong';
  document.getElementById('pair').textContent = 'zcode-nas://pair?' + query;
  document.getElementById('url').textContent = ADDRESS;
  document.getElementById('hdr').textContent = JSON.stringify(header);
  document.APP_QUERY = query;
}
async function copy(id) {
  const text = document.getElementById(id).textContent;
  try { await navigator.clipboard.writeText(text); return; } catch (e) {}
  const area = document.createElement('textarea');
  area.value = text; document.body.appendChild(area); area.select();
  document.execCommand('copy'); area.remove();
}
function openApp() {
  location.href = 'intent://pair?' + document.APP_QUERY + '#Intent;scheme=zcode-nas;package=com.tangzhuo.zcode.android;end';
}
function tick() {
  const left = CLOSES_AT - Date.now();
  const note = document.getElementById('countdown');
  if (left <= 0) {
    // 时间到了：把页面上的钥匙擦掉，不留痕迹。
    for (const id of ['pair', 'url', 'hdr']) { const el = document.getElementById(id); if (el) el.textContent = '（已隐藏）'; }
    if (note) note.textContent = '时间到了，钥匙已隐藏。要再配对：到 NAS 的 Docker 里把 zcode-nas 重启一下，再刷新这个页面。';
    return;
  }
  if (note) note.textContent = '钥匙还显示 ' + Math.floor(left / 60000) + ' 分 ' + Math.floor(left % 60000 / 1000) + ' 秒（只在盒子启动后 ' + WINDOW_MINUTES + ' 里交出来，怕被家里网络里别的设备看到）';
  setTimeout(tick, 1000);
}
document.querySelectorAll('input[name=tier]').forEach((radio) => radio.addEventListener('change', render));
render();
tick();
</script>`
        : hidden}
<p class="muted">复制不了就长按那段字，手动选中复制。</p>
</body></html>`;
}

// ── MCP：模型能看到的七个工具 ────────────────────────────────────────────────
/**
 * 手机这次连进来时带的档位：请求头 x-nas-mode 是 strong 就是「强配合」，其余一律「必要配合」。
 * 档位是 App 的 NAS 设置页里的开关；它改的就是请求头里这一个标记，用户看不到。
 */
function preferStrong(entry) {
    const raw = String(entry?.req?.headers["x-nas-mode"] || process.env.NAS_MODE || "necessary").trim().toLowerCase();
    return raw === "strong" || raw === "强配合";
}

/**
 * 每个请求建一个新的服务器实例（无状态），所以工具的说明可以按这一次带来的档位来写。
 *
 * 为什么把「说明书」写进工具描述：ZCode 不会读 MCP 服务器自带的 instructions，模型能稳定看到的只有
 * 工具描述（这七个又声明了始终可见）。所以「什么时候该用 NAS」「排队了怎么办」「NAS 是什么样的地方」
 * 「标准流程」都放在描述里——模型一连上就知道怎么用，不需要另外装技能、不需要任何人复制粘贴。
 */
function buildServer() {
    const entry = currentRequest.getStore();
    const strong = preferStrong(entry);
    const server = new McpServer({ name: "zcode-nas", version: VERSION }, { instructions: strong ? GUIDE_STRONG : GUIDE_NECESSARY });
    const readOnly = { readOnlyHint: true };
    /** 给手机那边看的声明：这七个工具始终放在模型的工具表里，不用靠「工具搜索」才发现。 */
    const alwaysVisible = { "anthropic/alwaysLoad": true };
    /** 手机那边调用工具有个默认时限（通常 30 秒）。跑命令的自己声明更长的，用户就不用去改设置。 */
    const longRunning = { ...alwaysVisible, timeoutMs: (RUN_MAX_SEC + 30) * 1000 };

    const when = strong
        ? "先比两边谁强：NAS 明显更强的活直接在 NAS 上做，哪怕手机上也有能凑合的轻量工具——大批量数据处理（手机上也有 pandas / numpy，数据量不大时手机更快）、Java / Kotlin / Gradle 编译、ffmpeg 音视频、大型编译、要跑很久的任务。两边差不多的（复制、改名、看文件、普通文本处理、小脚本）仍在手机上做，不必来回传文件。"
        : "默认在手机上做。只有两种情况才用 NAS：一是手机上没有这个工具而且装不上（先用 command -v 确认，不要凭印象）；二是手机会明显吃力（要编译大工程、内存不够、要跑很久）。手机上有、只是轻一点的工具（自带的 python、make、zip 这些），先用手机的。";
    const place = "NAS 是一台空的 Linux，只算不存：不是工作区、不是仓库、不是网盘，工程的家永远在手机上。" +
        "每个任务有自己的独立目录（命令默认就在这个目录里执行，也可以用环境变量 $NAS_WORK；不要在命令里直接写 /work 这个总目录）。" +
        `任务闲置后目录会自动删掉，不用你收拾；装过的工具最后一次使用 ${toolTtlHours > 0 ? `${minutesText(toolTtlHours * 60)}后自动清空` : "不会自动清空"}。` +
        "它平时还要放电影、存照片，所以处处让着它。";
    const flow = "标准流程：① 用 nas_link 把要处理的文件传上来（文件夹先 zip -r 打包）→ ② 用 nas_info 看环境，缺什么就 apt-get update && apt-get install -y <包名>（NAS 上就是 root，不用 sudo）→ ③ 在这个任务的目录里干活 → ④ 成果先打包，再用 nas_link 传回手机的工作区。不用你清理临时文件。";
    const queueRules = ` NAS 同时最多跑 ${MAX_JOBS} 个任务，没有空位时它不会干等，而是马上回你一句「排队中，前面还有几个」——这时由你决定：` +
        "这个活手机上能做（哪怕慢一点、工具轻一点）就在手机上做，并用 nas_job（stop: true）把排队的那个撤掉；手机上做不了就用 nas_job（waitSec: 50）等它，可以反复等。" +
        `不要重复提交同一条命令；排队的任务 ${Math.round(QUEUE_TIMEOUT_MS / 60_000)} 分钟没排上会自动作废。不管选哪样，都要跟用户说一声。`;

    server.registerTool("nas_info", {
        title: "NAS 上有什么",
        description: "问这台 NAS 有什么：系统、内存、被限制成多少、现在忙不忙、已经装了哪些常用工具、上次清空前装过什么。" +
            `【现在这一档：${strong ? "强配合" : "必要配合"}】${place}【什么时候用 NAS】${when} 决定要用 NAS 之后，动手前先问它，不要凭想象猜 NAS 上有没有某个工具。`,
        annotations: readOnly,
        _meta: { ...alwaysVisible, timeoutMs: 60_000 },
    }, async () => text(await systemInfo()));

    server.registerTool("nas_run", {
        title: "在 NAS 上跑命令",
        description: "在这台 NAS 的 Linux 里执行一条 shell 命令（bash），等它跑完，返回输出和退出码。" + flow + queueRules +
            " 另外几条规矩：命令里不要直接写 /work 这个总目录（它是所有任务共用的），写相对路径或 $NAS_WORK；" +
            "预计超过一分钟的命令加 background: true，它会立刻返回任务编号，之后用 nas_job 看结果（手机断线或锁屏都不影响它继续跑）；" +
            `手机 ${IDLE_STOP_MINUTES} 分钟不来联系，后台任务会被自动停掉，所以跑着的时候隔一阵要用 nas_job 看一眼；` +
            "不把 API Key、账号密码传上来；不跑和当前任务无关的东西；除了装工具，不碰任务目录以外的地方。" +
            " 盒子里一开始没有 curl 和 wget：要下载东西，先 apt-get install -y curl，或者用自带的 node（fetch）下。",
        inputSchema: z.object({
            command: z.string().describe("要执行的命令，可以带 && 和 |"),
            cwd: z.string().optional().describe("在哪个目录里跑，默认是这个任务自己的目录"),
            timeoutSec: z.number().int().min(1).max(RUN_MAX_SEC).optional().describe(`最长允许跑多少秒，默认 ${RUN_DEFAULT_SEC}，到点会连它的子进程一起停掉`),
            background: z.boolean().optional().describe("true = 不等它跑完，放到后台（长任务用）"),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
        _meta: longRunning,
    }, async (args) => text(await runCommand(args)));

    server.registerTool("nas_job", {
        title: "看一个任务",
        description: "查看 nas_run 提交的一个任务：排队中、还在跑、还是跑完了，输出是什么。" +
            "如果回的是「排队中」，由你决定：手机上能做就改在手机上做并用 stop: true 把它撤掉；手机上做不了就用 waitSec 等它（最多等 50 秒，可以反复等）。不要重复提交。" +
            "stop: true 可以撤掉排队中的，或停掉正在跑的。",
        inputSchema: z.object({
            id: z.string().describe("nas_run 返回的任务编号"),
            waitSec: z.number().int().min(0).max(50).optional().describe("最多等它多少秒，默认 0（立刻回答）"),
            stop: z.boolean().optional().describe("true = 撤掉排队中的，或停掉正在跑的"),
        }),
        _meta: { ...alwaysVisible, timeoutMs: 120_000 },
    }, async (args) => text(await jobStatus(args)));

    server.registerTool("nas_list", {
        title: "列 NAS 上的文件",
        description: "列出一个目录里有什么（带文件大小）。只用来看这个任务的目录里传上来、生成出来的文件。",
        inputSchema: z.object({
            path: z.string().optional().describe("目录，默认是这个任务自己的目录"),
            depth: z.number().int().min(1).max(4).optional().describe("往下展开几层，默认 2"),
        }),
        annotations: readOnly,
        _meta: alwaysVisible,
    }, async (args) => text(await listTree(args.path ? resolvePath(args.path) : (currentSpace()?.dir ?? WORK), args.depth ?? 2)));

    server.registerTool("nas_read", {
        title: "读 NAS 上的文件",
        description: "读 NAS 上的一个文本文件。大文件只给开头一部分，后面的用 nas_run 配合 sed -n、tail、grep 分段看。",
        inputSchema: z.object({
            path: z.string().describe("文件路径"),
            maxBytes: z.number().int().min(1).max(READ_MAX_BYTES).optional().describe(`最多读多少字节，默认 ${READ_MAX_BYTES}`),
        }),
        annotations: readOnly,
        _meta: alwaysVisible,
    }, async (args) => text(await readFileHead(resolvePath(args.path), args.maxBytes ?? READ_MAX_BYTES)));

    server.registerTool("nas_write", {
        title: "往 NAS 上写文件",
        description: "在 NAS 上写一个文本文件（目录不存在会自动建）。适合脚本、配置、补丁这类小文件；工程文件整体上传用 nas_link。",
        inputSchema: z.object({
            path: z.string().describe("文件路径，一般写在这个任务自己的目录里"),
            content: z.string().describe("文件内容"),
            append: z.boolean().optional().describe("true = 接在原内容后面，而不是覆盖"),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true },
        _meta: alwaysVisible,
    }, async (args) => text(await writeFile(resolvePath(args.path), args.content, args.append === true)));

    server.registerTool("nas_link", {
        title: "手机和 NAS 之间传文件",
        description: "要一个一次性的传文件链接（10 分钟内有效，用一次就作废）。download：把 NAS 上的一个文件传回手机；uploadName：把手机上的一个文件传到这个任务的目录里。" +
            "返回的命令是在**手机上**执行的，把最后那个本地路径换成你的就行，不需要用户动手。" +
            "传文件夹先打包（zip / tar）再传；链接失败了要重新要一个，不要重复用。",
        inputSchema: z.object({
            download: z.string().optional().describe("要传回手机的、NAS 上的文件路径"),
            uploadName: z.string().optional().describe("手机上的文件传上来之后叫什么名字（只要文件名）"),
        }),
        annotations: { readOnlyHint: false, openWorldHint: true },
        _meta: alwaysVisible,
    }, async (args) => text(await makeLink(args)));

    server.registerTool("nas_doctor", {
        title: "给 NAS 做体检",
        description: "给这台 NAS 做体检并给结论：好 / 有小毛病 / 需要重置 / 需要重建盒子。查的是：核心命令还在不在、包管理（dpkg / apt）好不好、磁盘和内存够不够、底账可不可靠、有没有系统文件被删、软件源连不连得上。" +
            "什么时候用：装东西失败、命令莫名报错、提示 apt / dpkg 坏了、内存被强行结束、环境像是坏了——先不带参数体检一次。" +
            "fix: true 做小修（把装了一半的包配置完、修好依赖、把被删的系统文件对应的包装回来），不清工具。" +
            "reset: true 重置回空盒子（清掉装的所有工具和任务文件，系统恢复成最初的样子；会清掉别的任务的临时文件，所以只有确认没有别的任务在用 NAS 时才这么做）。" +
            "结论是「需要重建盒子」时，自己修不了，照它给的话告诉用户怎么在 App 里重建。",
        inputSchema: z.object({
            fix: z.boolean().optional().describe("true = 顺手做小修"),
            reset: z.boolean().optional().describe("true = 重置回空盒子（会清掉装的工具）"),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true },
        _meta: { ...alwaysVisible, timeoutMs: 900_000 },
    }, async (args) => {
        const report = await doctor({ fix: args.fix === true, reset: args.reset === true });
        return text([`体检结论：${report.verdict}`, ...report.lines.map((line) => `· ${line}`), `建议：${report.advice}`].join("\n"));
    });

    return server;
}

/** 工具只回纯文字：模型那边各种协议版本都认。 */
function text(value) {
    return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

// ── nas_info ─────────────────────────────────────────────────────────────────
async function systemInfo() {
    const space = currentSpace();
    const lines = [];
    let osName = "Linux";
    try {
        const release = Object.fromEntries((await fs.readFile("/etc/os-release", "utf8")).split("\n")
            .filter((line) => line.includes("=")).map((line) => { const i = line.indexOf("="); return [line.slice(0, i), line.slice(i + 1).replace(/^"|"$/g, "")]; }));
        osName = [release.PRETTY_NAME || release.NAME].filter(Boolean).join(" ");
    } catch {}
    const cpus = os.cpus();
    lines.push(`系统：${osName}，${os.arch()}，${cpus.length} 核${cpus[0]?.model ? `（${cpus[0].model.trim()}）` : ""}`);
    lines.push(`内存：这台机器一共 ${fmtBytes(os.totalmem())}，现在可用 ${fmtBytes(os.freemem())}；这个盒子最多能用 ${await cgroupMemoryLimit()}`);
    lines.push(`CPU：这个机器 ${cpus.length} 核，这个盒子最多能用 ${await cgroupCpuLimit()}，而且抢 CPU 时排在最后（让着别的服务）`);
    if (space) lines.push(`这个任务的目录：${space.dir}（别的任务看不到、也动不了；命令默认在这里执行，也可以用 $NAS_WORK；闲置 ${SPACE_IDLE_HOURS} 小时后自动删掉）`);
    const memory = memoryUsage();
    if (memory) lines.push(`内存占用：这个盒子现在用了 ${fmtBytes(memory.current)}，上限 ${fmtBytes(memory.max)}`);
    const disk = await freeSpace();
    if (disk.ok) lines.push(`磁盘：这个盒子所在的磁盘还剩 ${fmtBytes(disk.free)}`);
    const usage = await workUsage();
    lines.push(`临时文件：现在一共用了 ${usage.usedMB} MB，上限 ${TASK_QUOTA_MB} MB`);
    lines.push(`忙不忙：正在跑 ${running} 个（最多 ${MAX_JOBS} 个），排队 ${queue.filter((job) => job.status === "queued").length} 个（最多 ${MAX_QUEUE} 个）`);
    lines.push(`手机 ${IDLE_STOP_MINUTES} 分钟不来联系，后台任务会被停掉`);
    const present = [], absent = [];
    const found = probeAll(`for t in ${PROBE_TOOLS.join(" ")}; do command -v "$t" >/dev/null 2>&1 && echo "+ $t" || echo "- $t"; done`);
    for (const line of found.split("\n")) (line.startsWith("+") ? present : absent).push(line.slice(2).trim());
    lines.push(`已经有的命令：${present.join(", ") || "（无）"}`);
    lines.push(`没有的（常见的）：${absent.join(", ") || "（无）"}`);
    for (const [label, command] of [["Node", "node -v"], ["npm", "npm -v"], ["Python", "python3 -V"], ["pip", "pip3 -V"], ["git", "git --version"]]) {
        const out = probe(command);
        if (out) lines.push(`${label}：${out}`);
    }
    lines.push("装东西：apt-get update && apt-get install -y <包名>（盒子里就是 root，不用 sudo）。");
    if (lastCleanup) {
        const packs = lastCleanup.packages || [];
        lines.push(`上次清空：${agoText(lastCleanup.at)}（${lastCleanup.reason}），腾出了约 ${lastCleanup.freedMB} MB。当时装过的包：${packs.length ? packs.join(", ") : "（没有通过 apt 装过包）"}` +
            (packs.length ? `；要用就一条命令装回来：apt-get update && apt-get install -y ${packs.join(" ")}` : ""));
        if (lastCleanup.newPaths?.length) lines.push(`当时新添过的目录和文件（已经删了）：${lastCleanup.newPaths.slice(0, 8).join("，")}`);
        if (lastCleanup.leftover?.length) lines.push(`没卸干净的包（还在）：${lastCleanup.leftover.join("，")}`);
    }
    lines.push(toolTtlHours > 0 ? `装的工具：最后一次使用 ${minutesText(toolTtlHours * 60)}后自动清空（也可以让用户在 App 的 NAS 设置里点「重置」）` : "装的工具：不会自动清空");
    lines.push("软件源里的东西往往偏老：Kotlin 编译器装上是 1.3.31、JDK 是 17。Kotlin 就按 1.3 的写法写（不要用 1.4 才有的新写法），别去下载别的版本。");
    lines.push("想看得更细（系统版本、装了什么、进程、挂载……），直接用 nas_run 去查；环境不对劲（装东西失败、命令莫名报错）就用 nas_doctor 给盒子体检。");
    lines.push("规矩：这里只算不存——文件从手机传上来、干完传回去，不留副本；不跑和当前任务无关的东西。");
    return lines.join("\n");
}

function agoText(time) {
    const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.round(minutes / 60);
    return hours < 48 ? `${hours} 小时前` : `${Math.round(hours / 24)} 天前`;
}

/** 跑一句只读的探测命令，回它输出的第一行（给「Node：v24.14.0」这种用）。 */
function probe(command) {
    return probeAll(command).split("\n")[0] || "";
}

/** 同上，但回全部输出。起不来、超时、退出码不为 0 都当作没有输出。 */
function probeAll(command) {
    // 探测版本号用工具站自己的 HOME 就行（盒子里本来就是 /root）；别的系统上也不会把缓存目录建到奇怪的地方去。
    const result = spawnSync("/bin/bash", ["-c", `${command} 2>&1`], { env: { ...childEnv(), HOME: process.env.HOME || "/root" }, encoding: "utf8", timeout: 8000 });
    return result.status === 0 ? result.stdout.trim() : "";
}

/** 跑一句系统命令（不占着进程等），回它的输出。 */
async function runSystem(command, timeoutMs) {
    return (await sysRun(command, timeoutMs)).out;
}

async function cgroupValue(file) {
    try { return (await fs.readFile(file, "utf8")).trim(); } catch { return ""; }
}

async function cgroupMemoryLimit() {
    let bytes = Number(await cgroupValue("/sys/fs/cgroup/memory.max"));
    if (!Number.isFinite(bytes) || bytes <= 0) bytes = Number(await cgroupValue("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
    return Number.isFinite(bytes) && bytes > 0 && bytes < 1e15 ? fmtBytes(bytes) : "没有限制";
}

async function cgroupCpuLimit() {
    const [quota, period] = (await cgroupValue("/sys/fs/cgroup/cpu.max")).split(" ");
    const v1quota = Number(await cgroupValue("/sys/fs/cgroup/cpu/cpu.cfs_quota_us"));
    const v1period = Number(await cgroupValue("/sys/fs/cgroup/cpu/cpu.cfs_period_us"));
    const compute = (q, p) => (q > 0 && p > 0 ? `${Number((q / p).toFixed(2))} 个核` : "没有限制");
    if (quota) return quota === "max" ? "没有限制" : compute(Number(quota), Number(period));
    if (v1quota > 0) return compute(v1quota, v1period);
    return "没有限制";
}

// ── 任务：提交、排队、启动 ──────────────────────────────────────────────────
function childEnv(job) {
    const env = { HOME: "/root", LANG: "C.UTF-8", TERM: "dumb", DEBIAN_FRONTEND: "noninteractive", NAS_WORK: job?.cwd ?? WORK };
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NPM_CONFIG_REGISTRY", "PIP_INDEX_URL"]) {
        if (process.env[name]) env[name] = process.env[name];
    }
    env.PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    return env;
}

let usageCache = { at: 0, usedMB: 0 };

/** 临时目录用了多少（du -sm，结果缓存 15 秒）。 */
async function workUsage() {
    if (Date.now() - usageCache.at < 15_000) return usageCache;
    const out = await new Promise((resolve) => {
        const child = spawn("du", ["-sm", WORK], { stdio: ["ignore", "pipe", "ignore"] });
        let text = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
        child.stdout.on("data", (chunk) => { text += chunk; });
        // 起不来、或者 10 秒没算完：当作不知道，不卡住后面的活。
        child.on("error", () => { clearTimeout(timer); resolve(""); });
        child.on("close", () => { clearTimeout(timer); resolve(text); });
    });
    const usedMB = Number(out.split("\t")[0]) || 0;
    usageCache = { at: Date.now(), usedMB };
    return usageCache;
}

async function runCommand(args) {
    const space = currentSpace();
    const blocked = guardCommand(args.command, space);
    if (blocked) return blocked;
    const usage = await workUsage();
    if (usage.usedMB > TASK_QUOTA_MB) {
        return `NAS 的临时文件已经用了 ${usage.usedMB} MB，超过上限 ${TASK_QUOTA_MB} MB，这次没有执行。\n先删掉这个任务里用不上的大文件，或者等任务结束（闲置后目录会自动删掉），再试。`;
    }
    const submitted = submitJob({
        command: args.command,
        cwd: args.cwd ? resolvePath(args.cwd, space) : (space?.dir ?? WORK),
        timeoutSec: args.timeoutSec,
        background: args.background === true,
        space,
    });
    if (submitted.refused) return submitted.refused;
    const job = submitted.job;
    // 没有空位：不干等，马上告诉模型在排队，让它自己决定是改在手机上做还是等。
    if (job.status === "queued") return queuedNotice(job);
    if (args.background) return startedNotice(job);
    await job.done;
    return jobReport(job);
}

function submitJob({ command, cwd, timeoutSec, background, space }) {
    if (queue.length >= MAX_QUEUE) {
        return { refused: `NAS 的队伍已经排了 ${queue.length} 个，这次没有接。请在手机上做，或者过一会儿再试；并跟用户说一声 NAS 忙。` };
    }
    const job = {
        id: `j_${randomBytes(4).toString("hex")}`,
        spaceId: space?.id ?? "default",
        command,
        cwd,
        timeoutSec: timeoutSec || null,
        background,
        status: "queued",
        queuedAt: Date.now(),
        startedAt: 0,
        endedAt: 0,
        exitCode: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        outBytes: 0,
        errBytes: 0,
        outCut: false,
        errCut: false,
    };
    job.done = new Promise((resolve) => { job.resolveDone = resolve; });
    queue.push(job);
    jobs.set(job.id, job);
    space?.jobs.add(job.id);
    pump();
    return { job };
}

/** 有空位就让排队的顶上，先来后到。 */
function pump() {
    while (running < MAX_JOBS && queue.length > 0) {
        // 内存或磁盘吃紧时先不放新任务出来，等巡检时松了再说（所以排队可能是因为资源紧，不只是没空位）。
        if (memoryTight() || diskTight()) return;
        const job = queue.shift();
        if (job.status === "queued") launch(job);
    }
}

function launch(job) {
    let child;
    try {
        // 自己一个进程组：停它的时候，它拉起来的子进程一起停。
        child = spawn("/bin/bash", ["-lc", job.command], { cwd: job.cwd, env: childEnv(job), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
        job.status = "exited"; job.exitCode = 127; job.stderr = `[没能启动] ${error.message}`;
        job.startedAt = job.endedAt = Date.now();
        job.resolveDone(job);
        return;
    }
    job.child = child;
    job.status = "running";
    job.startedAt = Date.now();
    running += 1;
    lastJobActivity = Date.now();
    // 内存紧张时先杀它，不杀工具站自己；CPU 上也让着别人。
    if (existsSync("/proc")) fs.writeFile(`/proc/${child.pid}/oom_score_adj`, "900").catch(() => {});
    try { os.setPriority(child.pid, 10); } catch {}

    const collect = (field, bytes, cut) => (chunk) => {
        job[bytes] += chunk.length;
        const room = OUT_CAP - job[field].length;
        if (room <= 0) { job[cut] = true; return; }
        job[field] += chunk.toString().slice(0, room);
        if (chunk.length > room) job[cut] = true;
    };
    child.stdout.on("data", collect("stdout", "outBytes", "outCut"));
    child.stderr.on("data", collect("stderr", "errBytes", "errCut"));

    let killer = null;
    if (job.timeoutSec) killer = setTimeout(() => { job.timedOut = true; killTree(child); }, job.timeoutSec * 1000);
    if (!job.timeoutSec && job.background) job.deadline = setTimeout(() => stopJob(job, "超过了后台任务最长的时间"), BACKGROUND_MAX_HOURS * 3600_000);
    child.on("error", (error) => { job.stderr += `\n[没能启动] ${error.message}`; });
    child.on("close", (code, signal) => {
        clearTimeout(killer);
        clearTimeout(job.deadline);
        running -= 1;
        job.status = "exited"; job.exitCode = code; job.signal = signal; job.endedAt = Date.now();
        lastJobActivity = Date.now();
        setTimeout(() => jobs.delete(job.id), JOB_KEEP_MS).unref();
        for (const [key, old] of jobs) {
            if (jobs.size <= 100) break;
            if (old.status === "exited" && key !== job.id) jobs.delete(key);
        }
        const owner = [...spaces.values()].find((space) => space.jobs.has(job.id));
        if (owner) owner.lastJobEnd = Date.now();
        usageCache.at = 0;
        job.resolveDone(job);
        pump();
    });
}

/** 排队中的任务被撤掉或作废：没执行，直接了结。 */
function dropQueued(job, why) {
    if (job.status !== "queued") return;
    const index = queue.indexOf(job);
    if (index >= 0) queue.splice(index, 1);
    job.status = "exited";
    job.cancelled = why;
    job.startedAt = job.endedAt = Date.now();
    job.resolveDone(job);
}

/** 删掉新添的一项。删不掉就歇半秒再试一次；还不行就把「哪一项、什么原因」交回去，别悄悄吞掉。 */
async function removeNew(target, recursive) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            await fs.rm(target, { recursive, force: true });
            return null;
        } catch (error) {
            if (attempt === 1) return `${target}：${error.code || error.message}`;
            await sleep(500);
        }
    }
    return null;
}

function killTree(child) {
    const signal = (name) => { try { process.kill(-child.pid, name); } catch { try { child.kill(name); } catch {} } };
    signal("SIGTERM");
    setTimeout(() => signal("SIGKILL"), 5000).unref();
}

function stopJob(job, why) {
    if (job.status === "queued") return dropQueued(job, why);
    if (job.status !== "running") return;
    job.stopped = why;
    killTree(job.child);
}

function queuedNotice(job) {
    const position = queue.indexOf(job) + 1;
    return [
        `排队中：${waitReason() || `NAS 现在没有空位（最多同时跑 ${MAX_JOBS} 个）`}，这条命令**还没有执行**。任务编号 ${job.id}，排在第 ${position} 位；正在跑的是：${runningSummary()}。`,
        "现在由你决定：",
        "  · 这个活手机上能做（哪怕慢一点、工具轻一点）→ 就在手机上做，并用 nas_job 把这条撤掉：",
        `      nas_job({ id: "${job.id}", stop: true })`,
        "  · 手机上做不了（缺工具、装不上、内存不够）→ 用 nas_job 等它，可以反复等：",
        `      nas_job({ id: "${job.id}", waitSec: 50 })`,
        `不要重复提交同一条命令。排队的任务 ${Math.round(QUEUE_TIMEOUT_MS / 60_000)} 分钟没排上会自动作废。不管选哪样，都跟用户说一声。`,
    ].join("\n");
}

function runningSummary() {
    const list = [...jobs.values()].filter((job) => job.status === "running");
    if (!list.length) return "（无）";
    return list.map((job) => `「${brief(job.command)}」已跑 ${fmtDuration(Date.now() - job.startedAt)}`).join("；");
}

function startedNotice(job) {
    return [
        `已经开始，任务编号 ${job.id}。它在 NAS 上自己跑，不受手机断线或锁屏影响。`,
        `用 nas_job（id: "${job.id}"）看结果；加 waitSec 可以等它一会儿。`,
        `手机 ${IDLE_STOP_MINUTES} 分钟不来问，它会被停掉，所以隔一阵要看一眼。`,
    ].join("\n");
}

async function jobStatus(args) {
    const space = currentSpace();
    const job = jobs.get(args.id);
    // 任务只能由它所属的那个任务看：别的任务连「有没有这个任务」都不该知道。
    if (!job || job.spaceId !== (space?.id ?? "default")) {
        return `没有编号是 ${args.id} 的任务。可能已经过期（跑完的任务只留一个小时），或者编号抄错了。`;
    }
    if (args.stop) {
        stopJob(job, "被要求撤掉或停止");
        await Promise.race([job.done, sleep(8000)]);
        return jobReport(job, "已处理。");
    }
    if (args.waitSec) await Promise.race([job.done, sleep(args.waitSec * 1000)]);
    if (job.status === "queued") return queuedNotice(job);
    if (job.status === "running") {
        return `任务 ${job.id} 还在跑，已经 ${fmtDuration(Date.now() - job.startedAt)}。要继续等就用 nas_job 加 waitSec。\n${jobReport(job, "到目前的输出")}`;
    }
    return jobReport(job);
}

function jobReport(job, title) {
    const state = jobResultText(job);
    const duration = fmtDuration((job.endedAt || Date.now()) - job.startedAt);
    const note = (cut, bytes, shown) => cut ? `（一共 ${fmtBytes(bytes)}，只给了前面的 ${fmtBytes(shown)}；完整输出请重定向到文件再分段看）` : "";
    const parts = [`$ ${job.command}`, `${title ? title + "，" : ""}${state}${job.cancelled ? "" : `，用时 ${duration}`}`];
    if (job.stdout) parts.push(`--- 输出 ---${note(job.outCut, job.outBytes, job.stdout.length)}\n${job.stdout}`);
    if (job.stderr) parts.push(`--- 错误输出 ---${note(job.errCut, job.errBytes, job.stderr.length)}\n${job.stderr}`);
    if (!job.stdout && !job.stderr) parts.push("（没有任何输出）");
    if (job.signal === "SIGKILL" && !job.stopped && !job.timedOut) {
        parts.push("（提示：它是被系统强行结束的，多半是这个盒子的内存不够。可以把任务拆小一点，或者等 NAS 空下来再跑）");
    }
    return parts.join("\n");
}

// ── nas_list / nas_read / nas_write ──────────────────────────────────────────
async function listTree(root, maxDepth) {
    if (!(await isDirectory(root))) return `${root} 不是一个存在的目录。`;
    const lines = [];
    let count = 0, hidden = 0;
    const walk = async (dir, depth, prefix) => {
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) { lines.push(`${prefix}（打不开：${error.code}）`); return; }
        entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
        for (const entry of entries) {
            if (count >= 300) { hidden += 1; continue; }
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (HEAVY_DIRS.has(entry.name) || depth >= maxDepth) {
                    let size = "";
                    try { size = `（${(await fs.readdir(full)).length} 项，没有展开）`; } catch {}
                    lines.push(`${prefix}${entry.name}/ ${size}`);
                } else {
                    lines.push(`${prefix}${entry.name}/`);
                    await walk(full, depth + 1, prefix + "  ");
                }
            } else {
                let size = "";
                try { size = fmtBytes((await fs.stat(full)).size); } catch {}
                lines.push(`${prefix}${entry.name}  ${size}`);
            }
            count += 1;
        }
    };
    await walk(root, 1, "");
    if (hidden) lines.push(`…还有 ${hidden} 项没有列出`);
    return [`${root}：`, lines.join("\n")].join("\n");
}

async function isDirectory(target) {
    try { return (await fs.stat(target)).isDirectory(); } catch { return false; }
}

async function readFileHead(file, maxBytes) {
    let stat;
    try { stat = await fs.stat(file); } catch { return `${file} 不存在。先用 nas_list 看看有什么。`; }
    if (!stat.isFile()) return `${file} 不是一个文件。`;
    const handle = await fs.open(file, "r");
    try {
        const buffer = Buffer.alloc(Math.min(stat.size, maxBytes));
        await handle.read(buffer, 0, buffer.length, 0);
        if (buffer.subarray(0, 8192).includes(0)) {
            return `${file} 是二进制文件（${fmtBytes(stat.size)}），不能当文字读。要把它传回手机用 nas_link 的 download。`;
        }
        const head = `（${fmtBytes(stat.size)}${stat.size > maxBytes ? `，只给了开头 ${fmtBytes(maxBytes)}；后面的用 nas_run：tail -c +${maxBytes + 1} 「${file}」，或者 grep / sed -n 分段看` : ""}）`;
        return `${file} ${head}\n${buffer.toString("utf8")}`;
    } finally {
        await handle.close();
    }
}

async function writeFile(file, content, append) {
    if (Buffer.byteLength(content) > WRITE_MAX_BYTES) return `没有写入：内容 ${fmtBytes(Buffer.byteLength(content))}，超过单次上限 ${fmtBytes(WRITE_MAX_BYTES)}。大文件用 nas_link 上传。`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, { encoding: "utf8", flag: append ? "a" : "w" });
    return `已${append ? "追加到" : "写入"} ${file}（${fmtBytes(Buffer.byteLength(content))}）。`;
}

// ── nas_link ─────────────────────────────────────────────────────────────────
function makeTicket(kind, file) {
    const id = randomBytes(24).toString("base64url");
    tickets.set(id, { kind, file, expiresAt: Date.now() + TICKET_TTL_MS });
    return id;
}

function makeLink(args) {
    if (!!args.download === !!args.uploadName) return "download 和 uploadName 二选一，只给一个。";
    const entry = currentRequest.getStore();
    if (!entry) return "这次拿不到手机连进来用的地址，拼不出链接。再试一次；还不行就把 NAS_PUBLIC_URL 设成形如 http://192.168.1.10:8787 后重启容器。";
    const base = publicBase(entry.req);
    const space = currentSpace();
    if (args.download) {
        const file = resolvePath(args.download, space);
        const url = `${base}/dl/${makeTicket("dl", file)}`;
        return [
            `取件链接（10 分钟内有效，只能用一次）：${url}`,
            "在**手机上**执行下面这条命令，把最后面的路径换成你要存到工作区的地方：",
            downloadCommand(url, `./${path.basename(file)}`),
            "传回来的文件落在手机的工作区里，之后就不要再去 NAS 上找它了。",
        ].join("\n\n");
    }
    const wanted = String(args.uploadName);
    if (!wanted || wanted !== path.basename(wanted) || wanted === "." || wanted === ".." || wanted.startsWith(".")) {
        return "uploadName 只要一个普通的文件名（比如 工程.zip），不要带路径，也不要以点开头。";
    }
    const url = `${base}/ul/${makeTicket("ul", path.join(space?.dir ?? WORK, wanted))}`;
    return [
        `上传链接（10 分钟内有效，只能用一次）：${url}`,
        "在**手机上**执行下面这条命令，把最后面的路径换成你要传的文件：",
        uploadCommand(url, "./要传的文件"),
        `文件会到这个任务的目录（${space?.dir ?? WORK}/${wanted}）。传文件夹先在手机上打包（zip 或 tar）再传。`,
    ].join("\n\n");
}

const downloadCommand = (url, target) =>
    `node -e 'fetch(process.argv[1]).then(r=>{if(!r.ok)throw new Error("HTTP "+r.status);return r.arrayBuffer()}).then(b=>{require("node:fs").writeFileSync(process.argv[2],Buffer.from(b));console.log("已取回 "+process.argv[2])})' "${url}" ${target}`;

const uploadCommand = (url, source) =>
    `node -e 'fetch(process.argv[1],{method:"PUT",body:require("node:fs").readFileSync(process.argv[2])}).then(async r=>{console.log("HTTP "+r.status+" "+(await r.text()).slice(0,300))})' "${url}" ${source}`;

// ── 装的工具的「底账」和清空 ────────────────────────────────────────────────
function skipPaths() {
    return new Set([
        ...SKIP_NAMES.map((name) => path.join(SYSTEM_ROOT, name)),
        path.join(SYSTEM_ROOT, "var", "tmp"),
        WORK,
        STATE_DIR,
    ].filter((item) => item !== SYSTEM_ROOT));
}

/** 系统里现在有哪些文件和目录，只记「类型 + 路径」。跳过伪文件系统、临时目录、任务目录和底账自己。 */
async function listSystem() {
    const skip = skipPaths();
    const out = [];
    const walk = async (dir) => {
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (skip.has(full)) continue;
            if (entry.isSymbolicLink()) { out.push(["l", full]); continue; }
            if (entry.isDirectory()) { out.push(["d", full]); await walk(full); continue; }
            out.push(["f", full]);
        }
    };
    await walk(SYSTEM_ROOT);
    return out;
}

/**
 * 记「底账」：盒子还是空的时候，系统里有哪些文件、装了哪些包，并且把系统设置和包的数据库**另拷一份**。
 * 只在第一次启动（或者容器被重建之后）记一次；之后重置就照着它来——底账里有的绝不删。
 *
 * 另拷的那份是重置能不依赖 apt、tar 的关键：哪怕模型把它们搞坏了，也能用 Node 自己把系统恢复回底账时的样子。
 */
async function ensureBaseline() {
    const manifestFile = path.join(BASELINE_DIR, "manifest.json");
    if (existsSync(manifestFile)) {
        // 底账在，但要看看是不是这个镜像的：盒子升级、换了基础镜像之后，旧底账就不能用了——
        // 照着它清，会把新镜像里自带的文件当成「新装的」删掉。
        let saved = null;
        try { saved = JSON.parse(readFileSync(manifestFile, "utf8")); } catch {}
        if (saved?.image === imageFingerprint()) return false;
        console.log("盒子换了镜像：旧底账作废，重新记一份。");
        await fs.rm(BASELINE_DIR, { recursive: true, force: true });
    }
    const entries = await listSystem();
    await fs.rm(BASELINE_DIR, { recursive: true, force: true });
    await fs.mkdir(BASELINE_DIR, { recursive: true });
    await fs.writeFile(path.join(BASELINE_DIR, "paths.txt"), entries.map(([type, file]) => `${type} ${file}`).join("\n") + "\n");
    await fs.writeFile(path.join(BASELINE_DIR, "packages.txt"), (await installedPackages()).join("\n") + "\n");
    const copied = [];
    for (const relative of STATE_COPY_DIRS) {
        const from = path.join(SYSTEM_ROOT, relative);
        if (!(await isDirectory(from))) continue;
        const result = await copyTree(from, path.join(BASELINE_DIR, "copy", relative));
        if (result.failed.length) console.log(`底账：${relative} 有几项没能另拷（${result.failed.slice(0, 3).join("；")}）`);
        copied.push(relative);
    }
    await fs.writeFile(manifestFile, JSON.stringify({ version: BASELINE_VERSION, image: imageFingerprint(), entries: entries.length, copied, createdAt: new Date().toISOString() }));
    await fs.writeFile(path.join(BASELINE_DIR, "sizes.json"), JSON.stringify(await diskUsageMb()));
    console.log(`底账已记：${entries.length} 项，另拷了 ${copied.join("、") || "（没有可拷的）"}。装的工具闲置到期后，或者盒子装坏了，会照着它恢复。`);
    return true;
}

/** 盒子是哪个「镜像」造出来的：系统版本、Node 版本、芯片架构合起来的一个指纹。 */
function imageFingerprint() {
    let release = "";
    try { release = readFileSync(path.join(SYSTEM_ROOT, "etc/os-release"), "utf8"); } catch {}
    return createHash("sha256").update(release).update("\0" + process.version + "\0" + os.arch()).digest("hex").slice(0, 16);
}

async function installedPackages() {
    const out = await runSystem("dpkg-query -W -f='${Package}\\n'", 20_000);
    return out.split("\n").map((name) => name.trim()).filter((name) => /^[\w.+-]+$/.test(name));
}

/** 系统目录现在一共占多少（MB），按顶层目录分。临时目录、伪文件系统不算。 */
async function diskUsageMb() {
    const skip = skipPaths();
    const names = (await fs.readdir(SYSTEM_ROOT).catch(() => [])).filter((name) => !skip.has(path.join(SYSTEM_ROOT, name)));
    if (!names.length) return { total: 0, byDir: {} };
    const out = await runSystem(`du -sm ${names.map((name) => quote(path.join(SYSTEM_ROOT, name))).join(" ")}`, 180_000);
    const byDir = {};
    for (const line of out.split("\n")) {
        const [mb, name] = line.split("\t");
        if (mb && name) byDir[path.basename(name)] = Number(mb) || 0;
    }
    return { total: Object.values(byDir).reduce((sum, mb) => sum + mb, 0), byDir };
}

/**
 * 重置：回到空盒子。到期自动清、用户点「重置」、模型要求重置，走的都是它。
 * 只有空闲时才做（有任务在跑、在排队、在传文件都不做）。
 *
 * 做法：① 先核对底账可不可靠——不可靠就什么都不动（宁可不清，也不能把系统删了）；
 * ② apt 还好的时候让它按规矩卸载（跑卸载脚本、停服务）；apt 坏了就跳过这一步；
 * ③ 删掉底账里没有的文件和目录（底账里有的绝不删）；④ 把系统设置和包的数据库按底账时的样子拷回去（只用 Node）；
 * ⑤ 收拾残余进程、清下载缓存。最后记下「当时装过什么」，下次要用一条命令就能装回来。
 */
async function cleanInstalledTools(reason) {
    if (cleaning) return { error: "正在重置，等它做完" };
    if (running > 0 || queue.length > 0 || transfers.size > 0) return { error: "NAS 正忙（有任务在跑、在排队，或者正在传文件），等它空下来再重置" };
    const problem = await baselineProblem();
    if (problem) {
        return { error: `没有重置：${problem}。这时不能动系统文件——需要重建盒子（在 NAS 的容器管理器里把这个项目停掉，再点「重建」）。盒子里的东西本来就是临时的，重建不影响手机上的任何东西。` };
    }
    cleaning = true;
    try {
        // 先把任务起的、还活着的进程收拾掉（比如模型起的常驻服务）：不清掉的话，它们会在下面删文件的时候又把东西写回来。
        killStrayProcesses();
        const before = (await diskUsageMb()).total;
        const baselinePackages = new Set(readLines(path.join(BASELINE_DIR, "packages.txt")));
        const extra = (await installedPackages()).filter((name) => !baselinePackages.has(name));
        if (extra.length && (await dpkgHealthy())) {
            if (probe("command -v apt-get")) await runSystem(`apt-get -y purge ${extra.map(quote).join(" ")}; apt-get -y autoremove --purge`, 600_000);
            else await runSystem(`dpkg --purge --force-all ${extra.map(quote).join(" ")}`, 600_000);
        }
        const swept = await sweepNewFiles();
        const state = await restoreState();
        await runSystem("apt-get clean", 60_000);
        killStrayProcesses();
        const after = (await diskUsageMb()).total;
        const failedDetail = [...swept.failed, ...state.failed];
        const rootDepth = SYSTEM_ROOT.split("/").length;
        lastCleanup = {
            at: Date.now(),
            reason,
            packages: extra,
            newPaths: swept.paths.filter((item) => item.split("/").length <= rootDepth + 3).slice(0, 12),
            removedCount: swept.paths.length,
            failedCount: failedDetail.length,
            // 没做成的每一项连同原因记下来（给排查的人看；nas_info 里只说个数）。
            failedDetail: failedDetail.slice(0, 12),
            restored: state.restored,
            leftover: (await installedPackages()).filter((name) => !baselinePackages.has(name)),
            freedMB: Math.max(0, before - after),
        };
        await writeState("last-cleanup.json", lastCleanup);
        // 清完当作「刚用过」，免得下一轮巡检又清一遍。
        lastJobActivity = Date.now();
        console.log(`已重置回空盒子（${reason}）：卸了 ${extra.length} 个包，删了 ${lastCleanup.removedCount} 项，恢复了 ${state.restored.join("、") || "（无）"}，腾出约 ${lastCleanup.freedMB} MB。`);
        return lastCleanup;
    } finally {
        cleaning = false;
    }
}

/** 把系统设置和包的数据库按底账时的样子拷回去。只覆盖和补回，不删东西——要删的上一步已经删完了。 */
async function restoreState() {
    const restored = [], failed = [];
    for (const relative of STATE_COPY_DIRS) {
        const from = path.join(BASELINE_DIR, "copy", relative);
        if (!(await isDirectory(from))) continue;
        const result = await copyTree(from, path.join(SYSTEM_ROOT, relative), { keep: (path) => LIVE_KEEP.has(path) });
        restored.push(relative);
        failed.push(...result.failed.map((item) => `${relative}/${item}`));
    }
    return { restored, failed };
}

/**
 * 把一个目录树原样搬到另一个位置（拷贝，不是移动）：普通文件拷内容、符号链接照原样重建（断掉的链接也照建）、
 * 目录递归进去，权限位跟着走。每一项各自试：一项出错不挡后面的，出错的记下来交回去。
 *
 * 不用 fs.cp：它碰到「断掉的符号链接」时，在不同版本的 Node 上行为不一样——绿联真机上（Node 24.23）
 * 拷回 /etc 时碰到第一个断链接就整体中断，后面的文件全没恢复；而 Debian 的 /etc/alternatives 里
 * 本来就有好几个这样的断链接。Mac 上的 Node 24.14 不会中断，所以本机验证发现不了。
 */
async function copyTree(from, to, { keep = () => false } = {}) {
    const failed = [];
    let copied = 0;
    const root = path.resolve(from);
    // 目标的根目录要先建出来，否则直接放在最外层的文件没地方落。
    try { await fs.mkdir(to, { recursive: true }); } catch (error) {
        return { copied: 0, failed: [`（建不出目标目录 ${to}）：${error.code || error.message}`] };
    }
    const walk = async (dir) => {
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) {
            failed.push(`${path.relative(root, dir) || "."}：${error.code || error.message}`);
            return;
        }
        // 先文件后目录：父目录的权限位最后再设，免得只读目录挡住里面文件的拷贝。
        for (const entry of [...entries].sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()))) {
            const source = path.join(dir, entry.name);
            const relative = path.relative(root, source).split(path.sep).join("/");
            if (keep(relative)) continue;
            const target = path.join(to, relative);
            try {
                if (entry.isSymbolicLink()) {
                    const link = await fs.readlink(source);
                    let existing = null;
                    try { existing = await fs.lstat(target); } catch {}
                    if (existing?.isSymbolicLink() && (await fs.readlink(target)) === link) continue;
                    if (existing) await fs.rm(target, { recursive: existing.isDirectory(), force: true });
                    await fs.symlink(link, target);
                } else if (entry.isDirectory()) {
                    await fs.mkdir(target, { recursive: true });
                    await walk(source);
                } else if (entry.isFile()) {
                    await fs.copyFile(source, target);
                    await fs.chmod(target, (await fs.lstat(source)).mode & 0o7777);
                } else {
                    continue;
                }
                copied += 1;
            } catch (error) {
                failed.push(`${relative}：${error.code || error.message}`);
            }
        }
    };
    await walk(root);
    return { copied, failed };
}

/** 底账可不可靠。重置之前必须先过这一关。 */
async function baselineProblem() {
    const manifestFile = path.join(BASELINE_DIR, "manifest.json");
    if (!existsSync(manifestFile)) return "还没有记底账";
    let manifest;
    try { manifest = JSON.parse(readFileSync(manifestFile, "utf8")); } catch { return "底账的清单读不出来"; }
    if (manifest.version !== BASELINE_VERSION) return "底账是旧版本的工具站记的";
    if (manifest.image !== imageFingerprint()) return "底账不是这个镜像的（应该重记却没有）";
    const lines = readLines(path.join(BASELINE_DIR, "paths.txt"));
    if (lines.length === 0 || lines.length !== manifest.entries) return "底账的文件清单和清单对不上";
    if (!(await isDirectory(path.join(BASELINE_DIR, "copy", "etc")))) return "底账里没有系统设置的备份";
    return null;
}

/** 包管理现在是不是好的（dpkg --audit 没有话说）。没有 dpkg 的机器当作好的。 */
async function dpkgHealthy() {
    if (!probe("command -v dpkg")) return true;
    return (await runSystem("dpkg --audit", 60_000)).trim().length === 0;
}

/** 底账里有、现在却没了的文件（被删掉的系统文件）。 */
async function missingBaselineFiles() {
    const missing = [];
    for (const line of readLines(path.join(BASELINE_DIR, "paths.txt"))) {
        const file = line.slice(line.indexOf(" ") + 1);
        try { await fs.lstat(file); } catch { missing.push(file); }
    }
    return missing;
}

/** 删掉底账里没有的文件和目录。整棵新目录不用往下走——里面自然也都是新的。 */
async function sweepNewFiles() {
    const known = new Map(readLines(path.join(BASELINE_DIR, "paths.txt")).map((line) => { const i = line.indexOf(" "); return [line.slice(i + 1), line.slice(0, i)]; }));
    const skip = skipPaths();
    const paths = [], failed = [];
    const walk = async (dir) => {
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (skip.has(full)) continue;
            const type = entry.isSymbolicLink() ? "l" : entry.isDirectory() ? "d" : "f";
            const was = known.get(full);
            if (was === undefined) {
                paths.push(full);
                const problem = await removeNew(full, type === "d");
                if (problem) failed.push(problem);
                continue;
            }
            if (was !== type) {
                // 原来是目录、现在被换成了别的：把现在这个拿掉，把（空的）目录补回来。
                paths.push(`${full}（被换掉了）`);
                const problem = await removeNew(full, type === "d");
                if (problem) failed.push(problem);
                if (was === "d") await fs.mkdir(full, { recursive: true }).catch(() => {});
                continue;
            }
            if (type === "d") await walk(full);
        }
    };
    await walk(SYSTEM_ROOT);
    return { paths, failed };
}

/** 收拾残余进程：任务起的、到点没跟着停的（比如自己起的常驻服务）。只在容器里做。 */
function killStrayProcesses() {
    if (!inContainer() || !existsSync("/proc")) return;
    for (const name of readdirSync("/proc")) {
        const pid = Number(name);
        if (!Number.isInteger(pid) || pid === process.pid) continue;
        try { process.kill(pid, "SIGKILL"); } catch {}
    }
}

/**
 * 给盒子体检：核心命令还在不在、包管理好不好、磁盘和内存够不够、底账可不可靠、有没有被删的系统文件、还连不连得上软件源。
 * 结论四种：好 / 有小毛病 / 需要重置 / 需要重建盒子。fix 做小修，reset 重置回空盒子。
 */
async function doctor({ fix = false, reset = false } = {}) {
    const notes = [];
    let verdict = "好";
    const worse = (level) => {
        const order = ["好", "有小毛病", "需要重置", "需要重建盒子"];
        if (order.indexOf(level) > order.indexOf(verdict)) verdict = level;
    };

    if (reset) {
        const result = await cleanInstalledTools("模型要求重置");
        if (result.error) { notes.push(`❌ 重置没有做成：${result.error}`); worse("需要重建盒子"); }
        else notes.push(`已经重置回空盒子：卸了 ${result.packages.length} 个包，删了 ${result.removedCount} 项，恢复了 ${result.restored.join("、") || "（无）"}，腾出约 ${result.freedMB} MB。`);
    }
    if (fix) notes.push(...(await lightRepair()));

    // 1 核心命令
    const missingCore = CRITICAL_FILES.filter((relative) => !existsSync(path.join(SYSTEM_ROOT, relative)));
    if (missingCore.length) {
        notes.push(`❌ 核心命令不见了：${missingCore.join("、")}。工具站自己没法把它们补回来。`);
        worse("需要重建盒子");
    } else {
        notes.push("核心命令都在。");
    }

    // 2 包管理（只查有没有 dpkg 的机器）
    const hasDpkg = existsSync(path.join(SYSTEM_ROOT, "usr/bin/dpkg")) || probe("command -v dpkg");
    let brokenPackages = false;
    if (!hasDpkg) {
        notes.push("包管理：这台机器没有 dpkg / apt（不是 Debian 系），这一项跳过。");
    } else {
        const audit = (await runSystem("dpkg --audit", 60_000)).trim();
        const depend = await sysRun("apt-get check", 120_000);
        if (audit) {
            notes.push(`⚠️ 有包装了一半或者没配置完：${brief(audit.split("\n").slice(0, 3).join("；"))}`);
            brokenPackages = true;
        }
        if (depend.code !== 0) {
            notes.push(`⚠️ 包的依赖关系坏了：${brief((depend.out.trim().split("\n").pop() || "").replace(/^E:\s*/, ""))}`);
            brokenPackages = true;
        }
        if (!brokenPackages) notes.push("包管理：好。");
    }
    if (brokenPackages) worse(fix ? "需要重置" : "有小毛病");

    // 3 磁盘
    const space = await freeSpace();
    if (space.ok) {
        notes.push(`磁盘：这个盒子所在的磁盘还剩 ${fmtBytes(space.free)}（一共 ${fmtBytes(space.total)}）。`);
        if (space.free < 500 * 1024 * 1024) { notes.push("⚠️ 磁盘快满了，装不了东西。"); worse("需要重置"); }
    }

    // 4 内存
    const memory = memoryUsage();
    if (memory) notes.push(`内存：这个盒子现在用了 ${fmtBytes(memory.current)}，上限 ${fmtBytes(memory.max)}。`);
    else notes.push("内存：这个盒子没有另外限制。");

    // 5 进程
    const procs = processCount();
    if (procs !== null) notes.push(`进程：盒子里现在有 ${procs} 个进程（任务加上它们拉起来的）。`);

    // 6 底账和被删的系统文件
    let owners = [];
    if (!CLEAN_ALLOWED) {
        // 不是容器、也没显式指系统目录：不记底账、不重置。只影响「清空 / 重置」这一项，不算毛病。
        notes.push("底账：这个环境不是容器，不记底账、也不做重置（只影响「清空 / 重置」这一项）。");
    } else if (await baselineProblem()) {
        const problem = await baselineProblem();
        owners = [];
        notes.push(`❌ 底账不可靠：${problem}。装的东西没法安全地清掉。`);
        worse("需要重建盒子");
    } else {
        const missing = await missingBaselineFiles();
        owners = await ownersOf(missing);
        if (missing.length) {
            notes.push(`⚠️ 有 ${missing.length} 个系统文件被删了${owners.length ? `（属于：${owners.slice(0, 8).join("、")}${owners.length > 8 ? " 等" : ""}）` : ""}` +
                (owners.length ? `。一条命令能装回来：apt-get update && apt-get install --reinstall -y ${owners.join(" ")}` : "，而且不知道该重装哪个包"));
            worse(fix ? "需要重置" : "有小毛病");
        } else {
            notes.push(`底账：可靠（记了 ${readLines(path.join(BASELINE_DIR, "paths.txt")).length} 项），装的东西可以随时安全地清回空盒子。`);
        }
    }

    // 7 软件源连不连得上（只提醒，不算毛病）
    const mirror = (process.env.DEBIAN_MIRROR || "deb.debian.org").trim();
    notes.push((await canReach(mirror, 80)) ? `软件源：连得上 ${mirror}。` : `软件源：连不上 ${mirror}（现在装不了东西；可能没网，或者这个源在这边用不了）。`);

    const advice = {
        "好": "没问题，照常用。",
        "有小毛病": "先带着 fix: true 再体检一次让它修；修不好再带 reset: true 重置回空盒子（会清掉装的工具，下次要用再装）。",
        "需要重置": "建议带 reset: true 重置回空盒子（会清掉装的工具，下次要用再装）。",
        "需要重建盒子": "这个盒子自己修不好了。请告诉用户到 App 的「NAS 辅助」设置里按「重建盒子」的步骤做（在 NAS 的容器管理器里把这个项目停掉再重建，一两分钟）。NAS 上别的东西和手机上的东西都不受影响。",
    }[verdict];
    return { verdict, lines: notes, advice, missingPackages: owners };
}

/** 小修：不清工具，只把装了一半的包配置完、修好依赖、把被删的系统文件对应的包装回来。 */
async function lightRepair() {
    if (!probe("command -v dpkg")) return ["这台机器没有 dpkg，包这块不需要修。"];
    const done = [];
    const configure = await sysRun("dpkg --configure -a", 600_000);
    done.push(configure.code === 0 ? "把装了一半的包配置完了（dpkg --configure -a）。" : `配置装了一半的包没成功：${brief(configure.out.trim().split("\n").pop() || "")}`);
    const depend = await sysRun("apt-get -f install -y", 600_000);
    done.push(depend.code === 0 ? "依赖关系没问题，或者已经修好了。" : `修依赖关系没成功：${brief(depend.out.trim().split("\n").pop() || "")}`);
    const owners = await ownersOf(await missingBaselineFiles());
    if (owners.length) {
        const reinstall = await sysRun(`apt-get update && apt-get install --reinstall -y ${owners.map(quote).join(" ")}`, 900_000);
        done.push(reinstall.code === 0 ? `把被删的系统文件对应的包装回来了：${owners.join("、")}。` : `想装回被删的系统文件（${owners.slice(0, 5).join("、")}）没成功：${brief(reinstall.out.trim().split("\n").pop() || "")}`);
    }
    return done;
}

/** 这些文件属于哪些包（给「被删的系统文件该重装哪个包」用）。 */
async function ownersOf(files) {
    if (!files.length || !probe("command -v dpkg")) return [];
    const names = files.slice(0, 60).map((file) => quote("/" + path.relative(SYSTEM_ROOT, file).split(path.sep).join("/")));
    const out = await runSystem(`dpkg --search ${names.join(" ")}`, 120_000);
    const owners = new Set();
    for (const line of out.split("\n")) {
        const colon = line.indexOf(": ");
        if (colon <= 0) continue;
        owners.add(line.slice(0, colon).split(",")[0].split(":")[0].trim());
    }
    return [...owners].filter((name) => /^[a-z0-9][\w.+-]*$/i.test(name)).slice(0, 20);
}

/** 磁盘还剩多少。量不出来就不算。 */
async function freeSpace() {
    try {
        const stat = await fs.statfs(SYSTEM_ROOT);
        return { ok: true, free: stat.bavail * stat.bsize, total: stat.blocks * stat.bsize };
    } catch {
        return { ok: false, free: 0, total: 0 };
    }
}

/** 这个盒子的内存：现在用了多少、上限多少（容器里才有）。 */
function memoryUsage() {
    try {
        const current = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8").trim());
        const maxText = readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim();
        if (!Number.isFinite(current) || maxText === "max") return null;
        return { current, max: Number(maxText) };
    } catch {
        return null;
    }
}

/** 内存吃紧：已经用了上限的 85% 以上。这时候再放新任务出来，多半会把它挤爆。 */
function memoryTight() {
    const memory = memoryUsage();
    return !!memory && memory.max > 0 && memory.current > memory.max * 0.85;
}

function diskTight() {
    return diskNow.ok && diskNow.free < 200 * 1024 * 1024;
}

function waitReason() {
    if (memoryTight()) return "NAS 现在内存吃紧（用得太满了，再跑会把别的任务挤爆）";
    if (diskTight()) return "NAS 现在磁盘快满了";
    return "";
}

function processCount() {
    if (!existsSync("/proc")) return null;
    return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).length;
}

/** 能不能连上某个地址的某个端口（3 秒内）。 */
function canReach(host, port) {
    return new Promise((resolve) => {
        const socket = connect({ host, port });
        const finish = (value) => { socket.destroy(); resolve(value); };
        socket.setTimeout(3000, () => finish(false));
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
    });
}

/** 跑一句系统命令，回退出码和输出；失败时退出码是 -1。 */
function sysRun(command, timeoutMs) {
    return new Promise((resolve) => {
        const child = spawn("/bin/bash", ["-c", `${command} 2>&1`], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdout.on("data", (chunk) => { if (out.length < 400_000) out += chunk; });
        child.on("error", () => { clearTimeout(timer); resolve({ code: -1, out }); });
        child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out }); });
    });
}

function readLines(file) {
    try { return readFileSync(file, "utf8").split("\n").filter(Boolean); } catch { return []; }
}

function readState(name) {
    try { return JSON.parse(readFileSync(path.join(STATE_DIR, name), "utf8")); } catch { return null; }
}

async function writeState(name, value) {
    await fs.mkdir(STATE_DIR, { recursive: true });
    await fs.writeFile(path.join(STATE_DIR, name), JSON.stringify(value));
}

function quote(value) {
    return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

// ── 定时巡检（每 10 秒）──────────────────────────────────────────────────────
setInterval(() => {
    const now = Date.now();
    freeSpace().then((space) => { diskNow = space; }).catch(() => {});
    // 资源松了、或者有任务刚结束：让排着的顶上。
    pump();
    // 1) 手机长时间不来：把它起的任务停掉、队伍清空、票据作废。
    if (now - lastSeen > IDLE_STOP_MINUTES * 60_000) {
        for (const job of [...jobs.values()]) stopJob(job, `手机 ${minutesText(IDLE_STOP_MINUTES)}没有来联系 NAS`);
        tickets.clear();
    }
    // 2) 排队超时的作废。
    for (const job of [...queue]) if (now - job.queuedAt > QUEUE_TIMEOUT_MS) dropQueued(job, "排队超时，没有排上");
    // 3) 闲置的任务目录删掉。
    for (const [key, space] of spaces) {
        for (const id of space.jobs) if (jobs.get(id)?.status === "exited") space.jobs.delete(id);
        if (spaceBusy(space) || now - Math.max(space.lastSeen, space.lastJobEnd) < SPACE_IDLE_HOURS * 3600_000) continue;
        fs.rm(space.dir, { recursive: true, force: true }).catch(() => {});
        spaces.delete(key);
    }
    // 4) 装的工具到期：最后一次使用之后再过了保质期，就清回空盒子（太占地方的提前清）。
    const idleMs = now - Math.max(lastSeen, lastJobActivity);
    const busy = running > 0 || queue.length > 0 || transfers.size > 0 || cleaning;
    if (CLEAN_ALLOWED && !busy && idleMs >= 10 * 60_000) {
        if (toolTtlHours > 0 && idleMs >= toolTtlHours * 3600_000) {
            cleanInstalledTools(`${minutesText(toolTtlHours * 60)}没有使用`).catch(() => {});
        } else if (toolTtlHours !== 0 && TOOL_QUOTA_MB > 0 && now - lastSizeCheck >= 10 * 60_000) {
            lastSizeCheck = now;
            grownMb().then((grown) => (grown > TOOL_QUOTA_MB ? cleanInstalledTools("装的东西超过了体积上限") : null)).catch(() => {});
        }
    }
    // 5) 过期的票据删掉。
    for (const [id, ticket] of tickets) if (ticket.expiresAt < now) tickets.delete(id);
}, 10_000).unref();

/** 装的工具现在比底账时多了多少（MB）。 */
async function grownMb() {
    try {
        const baseline = JSON.parse(readFileSync(path.join(BASELINE_DIR, "sizes.json"), "utf8"));
        return (await diskUsageMb()).total - baseline.total;
    } catch {
        return 0;
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 「60 分钟」「6 小时」「72 秒」：给提示里说时长用（本机验证时会设成很小的数）。 */
function minutesText(minutes) {
    if (minutes >= 120 && minutes % 60 === 0) return `${minutes / 60} 小时`;
    return Number.isInteger(minutes) ? `${minutes} 分钟` : `${Math.max(1, Math.round(minutes * 60))} 秒`;
}

function fmtBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtDuration(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

// ── 工具站自己要扛住 ────────────────────────────────────────────────────────
// 盒子是给人长期开着的：一次没接住的错误不该让它退出（退出了手机就找不到 NAS 了，要等 Docker 把它拉起来）。
process.on("uncaughtException", (error) => {
    console.log("工具站遇到一个没接住的错误（已经扛住，没有退出）：", error && (error.stack || error));
});
process.on("unhandledRejection", (reason) => {
    console.log("工具站遇到一个没处理的失败（已经扛住，没有退出）：", reason && (reason.stack || reason));
});
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
        for (const job of [...jobs.values()]) stopJob(job, "工具站要停了");
        // 给任务一点时间收尾，然后退出；Docker 会按 restart 策略决定要不要再把它拉起来。
        setTimeout(() => process.exit(0), 1500).unref();
    });
}
