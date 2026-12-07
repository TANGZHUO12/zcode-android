#!/usr/bin/env node
// 本机验证工具站：用和 App 里同一版的官方 MCP 客户端去连它，把该守的规矩逐条过一遍。不碰手机、不碰 NAS。
//
//   node build.mjs && node local-check.mjs
//
// 会起四个工具站实例（配置各不相同）：
//   8798  主实例：钥匙、七个工具、跑命令、排队、读写、传文件、状态口、任务隔离
//   8795  「清空工具」：给它一个假的系统目录，验证装的东西能清干净、原有的一个不少
//   8797  「手机长时间不来」「任务目录闲置后自动删」
//   8794  「队伍排满」「排队超时」
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const upstream = process.env.ZCODE_UPSTREAM_NODE_MODULES
    || path.resolve(here, "..", "zcode-android", "upstream", "ZCode", "node_modules");
const { Client, StreamableHTTPClientTransport } = await import(path.join(upstream, "@modelcontextprotocol", "client", "dist", "index.mjs"));
const program = process.env.NAS_UPLOAD_DIR ? path.join(process.env.NAS_UPLOAD_DIR, "nas-mcp.mjs") : path.resolve(here, "..", "上传到NAS", "nas-mcp.mjs");
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nas-check-")));

const TOKEN = "check-" + randomBytes(24).toString("base64url");
const auth = { authorization: "Bearer " + TOKEN };
const started = [];
let passed = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = (name) => { passed += 1; console.log(`  ok  ${name}`); };
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");
const rss = (child) => Number(spawnSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" }).stdout) / 1024;
const exists = (file) => fs.access(file).then(() => true, () => false);
const jobId = (text) => /任务编号 (j_[0-9a-f]+)/.exec(text)?.[1];
const lastLine = (text) => text.trim().split("\n").pop();
const statusOf = async (base) => (await fetch(base + "/status", { headers: auth })).json();
const put = (file, content) => fs.mkdir(path.dirname(file), { recursive: true }).then(() => fs.writeFile(file, content));

/** 停掉一个实例，并等它真的退出（它收到停止信号后要先把任务停好，要一两秒）。 */
async function stop(box) {
    if (box.child.exitCode !== null) return;
    const exited = new Promise((resolve) => box.child.once("exit", resolve));
    box.child.kill("SIGTERM");
    await Promise.race([exited, sleep(8000)]);
    await sleep(150);
}

/** 起一个工具站实例。 */
async function start(port, extraEnv = {}) {
    const work = path.join(root, `work-${port}`);
    await fs.mkdir(work, { recursive: true });
    const child = spawn("node", [program], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, NAS_TOKEN: TOKEN, NAS_PORT: String(port), NAS_WORK: work, ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    child.stdout.on("data", (chunk) => { log += chunk; });
    child.stderr.on("data", (chunk) => { log += chunk; });
    started.push(child);
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 80; i++) {
        try { if ((await fetch(base + "/healthz")).ok) break; } catch {}
        await sleep(100);
        if (i === 79) throw new Error(`端口 ${port} 的工具站没起来：\n${log}`);
    }
    return { child, base, work, log: () => log };
}

/**
 * 照 App 里的方式连：带钥匙的请求头。meta 是手机那边每次调用工具都会带的「这是哪个任务」标记。
 */
async function connect(base, { token = TOKEN, headers = {}, meta = null } = {}) {
    const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
        requestInit: { headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...headers } },
    });
    const client = new Client({ name: "zcode-local-check", version: "0" }, { capabilities: {} });
    await client.connect(transport);
    const call = async (name, args = {}, callMeta = meta) => {
        const result = await Promise.race([
            client.callTool({ name, arguments: args, ...(callMeta ? { _meta: callMeta } : {}) }),
            sleep(30_000).then(() => { throw new Error(`工具 ${name} 30 秒没有回答`); }),
        ]);
        return result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    };
    return { client, call };
}

try {
    console.log("== 1. 第一次配置用的网页");
    const main = await start(8798, { NAS_KEY_PAGE_MINUTES: "10", NAS_MAX_TRANSFER_MBPS: "2" });
    const idleRss = rss(main.child);
    // 网页里的引号是转义过的；浏览器显示的是转义回来之后的，这里照做。
    const page = (await (await fetch(main.base + "/")).text()).replaceAll("&quot;", '"').replaceAll("&amp;", "&");
    assert.match(page, /NAS 工具站在运行/);
    assert.ok(page.includes(`<code id="url">`), "网页上应该有「地址」一栏");
    assert.ok(page.includes(`<code id="hdr">`), "网页上应该有「请求头」一栏");
    assert.ok(page.includes(`const ADDRESS = ${JSON.stringify(main.base + "/mcp")}`), "地址应该是要填进 App 的那个");
    assert.match(page, /先选配合方式/);
    assert.ok(page.includes(`<code id="pair">`), "网页上应该有「配对码」一栏");
    assert.match(page, /钥匙还显示/);
    assert.match(page, /到 NAS 的 Docker 里把 zcode-nas 重启一下/);
    assert.match(page, /必要配合.*能手机就手机/);
    assert.match(page, /强配合.*NAS 明显更强的活/);
    assert.match(page, /header\['X-Nas-Mode'\] = 'strong'/);
    ok("网页给出配对码、地址和请求头，档位在这里选（选中哪个，请求头里就带着哪个），还显示钥匙能看多久");
    const identity = await (await fetch(main.base + "/info")).json();
    assert.equal(identity.service, "zcode-nas");
    assert.equal(identity.pairingOpen, true);
    assert.ok(identity.pairingClosesInMs > 0 && identity.pairingClosesInMs <= 10 * 60_000);
    ok("App 问「你是工具站吗、现在能配对吗」（不用钥匙）：如实回答");
    const pair = await (await fetch(main.base + "/pair-code")).json();
    assert.equal(pair.url, main.base + "/mcp");
    assert.deepEqual(pair.headers, { Authorization: "Bearer " + TOKEN });
    assert.match(pair.code, /^zcode-nas:\/\/pair\?v=1&u=/);
    const parsed = new URL(pair.code);
    assert.equal(parsed.searchParams.get("u"), main.base + "/mcp");
    assert.equal(parsed.searchParams.get("k"), TOKEN);
    assert.equal(parsed.searchParams.get("m"), "necessary");
    assert.ok(pair.appLink.startsWith("intent://pair?v=1&u=") && pair.appLink.endsWith("#Intent;scheme=zcode-nas;package=com.tangzhuo.zcode.android;end"));
    ok("App 要配对码：一整块给过来（地址、钥匙、配合方式），还带一个手机上一点就跳进 App 的链接");
    const strongPair = await (await fetch(main.base + "/pair-code?mode=strong")).json();
    assert.deepEqual(strongPair.headers, { Authorization: "Bearer " + TOKEN, "X-Nas-Mode": "strong" });
    assert.equal(new URL(strongPair.code).searchParams.get("m"), "strong");
    ok("选「强配合」：配对码里就带着强配合");

    console.log("== 2. 钥匙");
    const refused = (status) => (error) => error.data?.status === status;
    await assert.rejects(connect(main.base, { token: "" }), refused(401));
    ok("不带钥匙：被挡在门外（401）");
    // 只改最后一位，并且一定改成一个不同的字符（真钥匙的最后一位可能本来就是 x）。
    await assert.rejects(connect(main.base, { token: TOKEN.slice(0, -1) + (TOKEN.endsWith("9") ? "x" : "9") }), refused(401));
    ok("钥匙错一位：同样被挡");
    const foreign = await fetch(main.base + "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, origin: "http://evil.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(foreign.status, 403);
    ok("钥匙对、但冒充从别的网站来敲：拒绝（403）");
    assert.equal((await fetch(main.base + "/nope")).status, 404);
    ok("乱敲别的地址：404");

    console.log("== 3. 连上、看工具");
    const mainClient = await connect(main.base);
    const { tools } = await mainClient.client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["nas_doctor", "nas_info", "nas_job", "nas_link", "nas_list", "nas_read", "nas_run", "nas_write"]);
    console.log("     工具站报上来的名字和版本：", JSON.stringify(await mainClient.client.getServerVersion()));
    ok("八个工具都在：info / run / job / list / read / write / link / doctor");
    const runMeta = tools.find((tool) => tool.name === "nas_run")._meta;
    assert.equal(runMeta?.timeoutMs, 930_000, "跑命令的工具应当自己声明最长时限");
    assert.ok(tools.every((tool) => tool._meta?.["anthropic/alwaysLoad"] === true), "八个工具都应当声明「始终放进模型的工具表」");
    ok("工具自己声明了「可能跑很久」和「始终可见」：用户不用去改超时设置");
    const describe = (name) => tools.find((tool) => tool.name === name).description;
    assert.match(describe("nas_run"), /没有空位时它不会干等，而是马上回你一句「排队中/);
    assert.match(describe("nas_run"), /就在手机上做，并用 nas_job（stop: true）把排队的那个撤掉/);
    assert.match(describe("nas_run"), /waitSec: 50/);
    assert.match(describe("nas_job"), /如果回的是「排队中」，由你决定/);
    assert.match(describe("nas_run"), /标准流程/);
    assert.match(describe("nas_info"), /【现在这一档：必要配合】/);
    assert.match(describe("nas_info"), /【什么时候用 NAS】默认在手机上做/);
    assert.match(describe("nas_info"), /24 小时后自动清空/);
    assert.match(describe("nas_run"), /命令里不要直接写 \/work 这个总目录/);
    assert.match(describe("nas_doctor"), /体检并给结论：好 \/ 有小毛病 \/ 需要重置 \/ 需要重建盒子/);
    assert.match(describe("nas_doctor"), /装东西失败、命令莫名报错/);
    ok("说明书就在工具描述里：什么时候用、排队了怎么办、标准流程、工具会过期");
    const strongClient = await connect(main.base, { headers: { "X-Nas-Mode": "strong" } });
    const strongTools = (await strongClient.client.listTools()).tools;
    const strongInfo = strongTools.find((tool) => tool.name === "nas_info").description;
    assert.match(strongInfo, /【现在这一档：强配合】/);
    assert.match(strongInfo, /NAS 明显更强的活直接在 NAS 上做/);
    await strongClient.client.close();
    ok("档位跟着请求头变：同一个工具站，选「强配合」就说「强配合」的话");

    console.log("== 4. nas_info");
    const info = await call2(mainClient, "nas_info");
    for (const piece of ["系统：", "内存：", "这个任务的目录：", "临时文件：", "忙不忙：正在跑 0 个", "已经有的命令：", "装东西：", "装的工具：最后一次使用 24 小时后自动清空", "磁盘：", "nas_doctor 给盒子体检"]) {
        assert.ok(info.includes(piece), `nas_info 里缺「${piece}」\n${info}`);
    }
    console.log(info.split("\n").map((line) => "     " + line).join("\n"));
    ok("NAS 上有什么：系统、内存、这个任务的目录、忙不忙、已有的命令、工具的保质期都报出来了");
    const invalid = await mainClient.client.callTool({ name: "nas_run", arguments: { command: "echo x", timeoutSec: 99999 } });
    assert.equal(invalid.isError, true, "参数不合法应当报 isError");
    console.log("     模型看到的：", invalid.content[0].text.split("\n")[0].slice(0, 140));
    ok("参数不合法（超时 99999 秒）：被挡回");
    const HEALTH = await call2(mainClient, "nas_doctor");
    assert.match(HEALTH, /体检结论：好/);
    assert.match(HEALTH, /· 核心命令都在。/);
    assert.match(HEALTH, /· 磁盘：/);
    assert.match(HEALTH, /建议：没问题，照常用。/);
    console.log(HEALTH.split("\n").map((line) => "     " + line).join("\n"));
    ok("给 NAS 做体检：结论是「好」，并且说清了每一项");

    console.log("== 5. nas_run");
    const ran = await call2(mainClient, "nas_run", { command: "echo 离开-hi && pwd" });
    assert.match(ran, /离开-hi/);
    assert.equal(lastLine(ran), path.join(main.work, "default"), "没说是哪个任务时，默认目录是 /work/default");
    assert.match(ran, /退出码 0/);
    assert.equal(lastLine(await call2(mainClient, "nas_run", { command: "echo $NAS_WORK" })), path.join(main.work, "default"));
    ok("跑一条命令：输出、所在目录（$NAS_WORK 也指它）、退出码都对");
    const failed = await call2(mainClient, "nas_run", { command: "echo 出错了 >&2; exit 3" });
    assert.match(failed, /退出码 3/);
    assert.match(failed, /出错了/);
    ok("命令失败：退出码和错误输出都带回来了");
    const timed = await call2(mainClient, "nas_run", { command: "sleep 4747", timeoutSec: 1 });
    assert.match(timed, /超时被停/);
    await sleep(600);
    assert.equal(spawnSync("pgrep", ["-f", "sleep 4747"], { encoding: "utf8" }).stdout.trim(), "", "超时之后进程应该已经被杀干净");
    ok("超时：1 秒到点就停，而且不留残余进程");
    const heavy = await call2(mainClient, "nas_run", { command: "head -c 400000 /dev/zero | tr '\\0' 'x'" });
    assert.match(heavy, /一共 390\.6 KB，只给了前面的 29\.3 KB/);
    ok("输出太大：只回前面一段，并说明一共多少");
    assert.equal(lastLine(await call2(mainClient, "nas_run", { command: "pwd", cwd: "/usr" })), "/usr");
    ok("可以指定别的目录");
    assert.match(await call2(mainClient, "nas_run", { command: "ls /work" }), /没有执行：命令里写的 \/work 是所有任务共用的总目录/);
    for (const command of ["rm -rf /work/*", "rm -rf /work/", "ls /work/.", "cd /work && ls", 'ls "/work"', "rm -rf /work/../work/*", "D=/work; rm -rf $D/*", "cat /work/别的任务的文件"]) {
        assert.match(await call2(mainClient, "nas_run", { command }), /没有执行：命令里写的 \/work 是所有任务共用的总目录/, `应当挡住：${command}`);
    }
    ok("想在命令里直接动总目录（ls /work、rm -rf /work/*、cd /work、带引号的、带变量的）：全都挡住，一条都没执行");
    assert.match(await call2(mainClient, "nas_run", { command: "echo /workspace /work.bin /usr/share/work" }), /退出码 0/);
    // 自己目录的真实路径（容器里就是 /work/default；本机验证时临时目录在别处）
    assert.match(await call2(mainClient, "nas_run", { command: `ls ${main.work}/default` }), /退出码 0/);
    ok("长得像但不是总目录的（/workspace、/work.bin）、自己目录的真实路径：不误伤");

    console.log("== 6. 后台任务");
    const id = jobId(await call2(mainClient, "nas_run", { command: "sleep 2; echo 后台跑完了", background: true }));
    assert.ok(id, "应该返回任务编号");
    assert.match(await call2(mainClient, "nas_job", { id }), /还在跑/);
    const finished = await call2(mainClient, "nas_job", { id, waitSec: 15 });
    assert.match(finished, /退出码 0/);
    assert.match(finished, /后台跑完了/);
    ok("长任务放后台：马上拿到编号，等着它跑完能拿到完整输出");
    const stuck = jobId(await call2(mainClient, "nas_run", { command: "sleep 300", background: true }));
    assert.match(await call2(mainClient, "nas_job", { id: stuck, stop: true }), /已停止/);
    ok("后台任务可以停掉");
    assert.match(await call2(mainClient, "nas_job", { id: "j_没有这个" }), /没有编号是/);
    ok("问一个不存在的任务：如实说没有");

    console.log("== 7. 排队：没有空位时必须让模型知道");
    const holders = [];
    for (let i = 0; i < 2; i++) holders.push(jobId(await call2(mainClient, "nas_run", { command: "sleep 60", background: true })));
    assert.equal((await statusOf(main.base)).running, 2);
    const queueStart = Date.now();
    const queuedText = await call2(mainClient, "nas_run", { command: "echo 排队的 > 排队标记.txt" });
    const queueWait = Date.now() - queueStart;
    const waiting = jobId(queuedText);
    assert.ok(waiting && /排队中/.test(queuedText), `应该在排队：\n${queuedText}`);
    assert.ok(queueWait < 5000, `排队时应该马上回答，不该干等（实际 ${queueWait} ms）`);
    ok("两个在跑时提交第三个：马上回答「排队中」，不干等");
    for (const piece of ["还没有执行", "排在第 1 位", "在手机上做", `nas_job({ id: "${waiting}", stop: true })`, `nas_job({ id: "${waiting}", waitSec: 50 })`, "不要重复提交", "正在跑的是"]) {
        assert.ok(queuedText.includes(piece), `排队的回答里缺「${piece}」\n${queuedText}`);
    }
    console.log("     模型看到的：\n" + queuedText.split("\n").map((line) => "       " + line).join("\n"));
    ok("排队的回答里说清了：还没执行、排第几、正在跑什么，以及两条路（手机做 / 等）怎么选");
    const queuedState = await statusOf(main.base);
    const queuedJob = queuedState.jobs.find((job) => job.status === "queued");
    assert.equal(queuedState.jobs.filter((job) => job.status === "queued").length, 1);
    assert.equal(queuedJob.position, 1);
    assert.equal(queuedJob.result, "排队中");
    ok("状态口也看得到「排队中、第几位」（界面画进度条用）");
    assert.match(await call2(mainClient, "nas_job", { id: waiting }), /排队中/);
    assert.match(await call2(mainClient, "nas_job", { id: waiting, stop: true }), /没有执行（被要求撤掉或停止）/);
    await sleep(1200);
    assert.equal(await exists(path.join(main.work, "default", "排队标记.txt")), false, "撤掉的排队任务不该被执行");
    ok("模型选「改在手机上做」：把排队的撤掉，它确实没有执行");
    const third = jobId(await call2(mainClient, "nas_run", { command: "echo 三号任务" }));
    assert.ok(third);
    assert.match(await call2(mainClient, "nas_job", { id: third, waitSec: 3 }), /排队中/);
    for (const held of holders) await call2(mainClient, "nas_job", { id: held, stop: true });
    const thirdDone = await call2(mainClient, "nas_job", { id: third, waitSec: 20 });
    assert.match(thirdDone, /退出码 0/);
    assert.match(thirdDone, /三号任务/);
    assert.equal((await statusOf(main.base)).running, 0);
    ok("模型选「等」：空出位置后排队的自己顶上，等着能拿到结果");

    console.log("== 8. 读写文件");
    assert.match(await call2(mainClient, "nas_write", { path: "/work/工程/说明.txt", content: "第一版\n" }), /已写入/);
    assert.match(await call2(mainClient, "nas_write", { path: "工程/说明.txt", content: "第二行\n", append: true }), /已追加/);
    const read = await call2(mainClient, "nas_read", { path: "/work/工程/说明.txt" });
    assert.ok(read.endsWith("第一版\n第二行\n"), `读回来的不对：${JSON.stringify(read)}`);
    ok("写、追加、读：内容一致（子目录自动建；写 /work/… 和写相对路径是同一个文件）");
    assert.match(await call2(mainClient, "nas_read", { path: "/work/没有这个.txt" }), /不存在/);
    ok("读不存在的文件：提示先用 nas_list 看");
    await call2(mainClient, "nas_run", { command: "head -c 300000 /dev/zero | tr '\\0' 'a' > 大文件.txt; printf '\\0\\1\\2' > 图片.dat" });
    assert.match(await call2(mainClient, "nas_read", { path: "/work/大文件.txt", maxBytes: 1000 }), /只给了开头 1000 B/);
    assert.match(await call2(mainClient, "nas_read", { path: "/work/图片.dat" }), /二进制文件/);
    ok("大文件只给开头、二进制不当文字读");
    const list = await call2(mainClient, "nas_list", { path: "/work" });
    assert.match(list, /工程\//);
    assert.match(list, /大文件\.txt\s+293\.0 KB/);
    assert.match(list, /说明\.txt/);
    ok("列目录：层级和大小都对");

    console.log("== 9. 手机和 NAS 之间传文件");
    const payload = randomBytes(1024 * 1024);
    const uploadUrl = /(http:\/\/\S+\/ul\/\S+)/.exec(await call2(mainClient, "nas_link", { uploadName: "上传的包.bin" }))?.[1];
    assert.ok(uploadUrl, "应该给出上传链接");
    const putStart = Date.now();
    const uploaded = await fetch(uploadUrl, { method: "PUT", body: payload });
    assert.equal(uploaded.status, 200);
    const putSeconds = (Date.now() - putStart) / 1000;
    assert.ok(putSeconds >= 0.35, `限速 2 MB/秒，1 MB 不该瞬间传完（实际 ${putSeconds.toFixed(2)} 秒）`);
    assert.equal(sha(await fs.readFile(path.join(main.work, "default", "上传的包.bin"))), sha(payload));
    ok(`上传：内容一字不差，而且按限速走（1 MB 用了 ${putSeconds.toFixed(1)} 秒）`);
    assert.equal((await fetch(uploadUrl, { method: "PUT", body: "再来一次" })).status, 410);
    ok("上传链接只能用一次");
    const downloadUrl = /(http:\/\/\S+\/dl\/\S+)/.exec(await call2(mainClient, "nas_link", { download: "/work/上传的包.bin" }))?.[1];
    const got = Buffer.from(await (await fetch(downloadUrl)).arrayBuffer());
    assert.equal(sha(got), sha(payload));
    ok("取件：内容一字不差");
    assert.equal((await fetch(downloadUrl)).status, 410);
    ok("取件链接只能用一次");
    assert.match(await call2(mainClient, "nas_link", { download: "/work/a", uploadName: "b" }), /二选一/);
    assert.match(await call2(mainClient, "nas_link", { uploadName: "../跑出去" }), /不要带路径/);
    ok("同时要上传和下载、上传文件名带路径：都挡住");

    console.log("== 10. 手机界面用的「状态口」");
    assert.equal((await fetch(main.base + "/status")).status, 401);
    const quiet = await statusOf(main.base);
    assert.equal(quiet.busy, false);
    assert.deepEqual(quiet.jobs.filter((job) => job.status === "running" || job.status === "queued"), []);
    assert.equal(quiet.jobs.find((job) => job.command === "echo 离开-hi && pwd").result, "退出码 0");
    assert.equal(quiet.jobs.find((job) => job.command === "sleep 4747").result, "超时被停");
    assert.equal(quiet.jobs.find((job) => job.command.startsWith("echo 排队的")).result, "没有执行（被要求撤掉或停止）");
    ok("要带钥匙才能问；空闲时说「不忙」，刚跑完的报出结果");
    assert.ok(quiet.app.requests >= 1 && quiet.app.paired === true && typeof quiet.app.lastAgoMs === "number", "应该记得 App 带着钥匙来连过");
    assert.ok(quiet.app.lastAgoMs < 60_000, "最近一次应该是刚才");
    ok("从 NAS 这头看得出「手机带着钥匙来连过」（配对成没成，不用只看手机）");
    const watching = jobId(await call2(mainClient, "nas_run", { command: "sleep 30", background: true }));
    const working = await statusOf(main.base);
    const runningNow = working.jobs.filter((job) => job.status === "running");
    assert.equal(working.busy, true);
    assert.equal(runningNow.length, 1);
    assert.equal(runningNow[0].id, watching);
    assert.equal(runningNow[0].result, null);
    const link = /(http:\/\/\S+\/dl\/\S+)/.exec(await call2(mainClient, "nas_link", { download: "/work/上传的包.bin" }))?.[1];
    const downloading = fetch(link);
    await sleep(200);
    const midFlight = await statusOf(main.base);
    await downloading;
    assert.equal(midFlight.transfers.length, 1, "传文件的时候状态口应该看得到它");
    console.log("     正在跑：", JSON.stringify(runningNow[0]).slice(0, 200));
    console.log("     正在传：", JSON.stringify(midFlight.transfers[0]));
    ok("有任务在跑：报出是哪条命令、跑了多久；传文件时：报出是哪个文件、传了多少、一共多少");
    await call2(mainClient, "nas_job", { id: watching, stop: true });
    ok(`空闲 ${idleRss.toFixed(0)} MB，忙完之后 ${rss(main.child).toFixed(0)} MB（工具站自己）`);

    console.log("== 11. 并发任务互不影响：每个任务一个独立目录");
    const taskA = await connect(main.base, { meta: { session_id: "任务A" } });
    const taskB = await connect(main.base, { meta: { session_id: "任务B" } });
    const subOfA = await connect(main.base, { meta: { session_id: "任务A-子任务", root_session_id: "任务A" } });
    const dirA = lastLine(await call2(taskA, "nas_run", { command: "pwd" }));
    const dirB = lastLine(await call2(taskB, "nas_run", { command: "pwd" }));
    assert.notEqual(dirA, dirB);
    assert.ok(dirA.startsWith(main.work + "/s_") && dirB.startsWith(main.work + "/s_"), `应该是两个不同的任务目录：${dirA} / ${dirB}`);
    assert.equal(lastLine(await call2(subOfA, "nas_run", { command: "echo $NAS_WORK" })), dirA);
    ok("不同任务各有各的目录；同一个任务派生的子任务和父任务共用一个");
    await call2(taskA, "nas_write", { path: "/work/a.txt", content: "来自A\n" });
    await call2(taskB, "nas_write", { path: "/work/b.txt", content: "来自B\n" });
    assert.equal(await exists(path.join(dirA, "a.txt")), true);
    assert.equal(await exists(path.join(dirB, "a.txt")), false);
    const listA = await call2(taskA, "nas_list", { path: "/work" });
    const listB = await call2(taskB, "nas_list", { path: "/work" });
    assert.match(listA, /a\.txt/);
    assert.doesNotMatch(listA, /b\.txt/);
    assert.match(listB, /b\.txt/);
    assert.doesNotMatch(listB, /a\.txt/);
    ok("A 写的文件 B 看不到：/work 在每个任务眼里就是它自己的目录");
    assert.match(await call2(subOfA, "nas_read", { path: "/work/a.txt" }), /来自A/);
    ok("同一个任务的子任务读得到父任务的文件");
    assert.match(await call2(taskB, "nas_read", { path: "/work/a.txt" }), /不存在/);
    const leak = await call2(taskB, "nas_run", { command: "cat /work/a.txt" });
    assert.match(leak, /没有执行：命令里写的 \/work 是所有任务共用的总目录/);
    assert.doesNotMatch(leak, /来自A/);
    assert.match(await call2(taskB, "nas_run", { command: "rm -rf /work/*" }), /没有执行/);
    assert.match(await call2(taskB, "nas_run", { command: "ls /work" }), /没有执行/);
    assert.equal(await exists(path.join(dirA, "a.txt")), true);
    ok("想在命令里直接动总目录（偷看 A 的文件、rm -rf /work/*）：挡住，A 的文件完好");
    // 自己目录的真实路径（容器里就是 /work/s_xxx）、$NAS_WORK、相对路径
    const mine = await call2(taskA, "nas_run", { command: `ls ${dirA} && ls $NAS_WORK && ls` });
    assert.equal(mine.split("a.txt").length - 1, 3, "三种写法都应该列到 a.txt");
    ok("用自己目录的真实路径、$NAS_WORK、相对路径都行");
    const jobB = jobId(await call2(taskB, "nas_run", { command: "sleep 30", background: true }));
    assert.match(await call2(taskA, "nas_job", { id: jobB }), /没有编号是/);
    assert.match(await call2(taskB, "nas_job", { id: jobB, stop: true }), /已停止/);
    ok("后台任务只能由它所属的任务查看和停止");
    // 两个任务同时在跑，各自提交互不干扰
    const pairA = jobId(await call2(taskA, "nas_run", { command: "echo A的任务 > 结果.txt", background: true }));
    const pairB = jobId(await call2(taskB, "nas_run", { command: "echo B的任务 > 结果.txt", background: true }));
    assert.match(await call2(taskA, "nas_job", { id: pairA, waitSec: 10 }), /退出码 0/);
    assert.match(await call2(taskB, "nas_job", { id: pairB, waitSec: 10 }), /退出码 0/);
    assert.equal(await fs.readFile(path.join(dirA, "结果.txt"), "utf8"), "A的任务\n");
    assert.equal(await fs.readFile(path.join(dirB, "结果.txt"), "utf8"), "B的任务\n");
    ok("两个任务同时跑、写同名文件：各写各的，谁也没覆盖谁");
    await Promise.all([taskA.client.close(), taskB.client.close(), subOfA.client.close()]);
    await mainClient.client.close();

    console.log("== 12. 装的工具会过期、盒子装坏了能重置、体检");
    const system = path.join(root, "system");
    const state = path.join(root, "state");
    const core = ["/bin/bash", "/bin/sh", "/usr/bin/env", "/bin/ls", "/bin/cp", "/bin/rm", "/bin/mkdir", "/usr/bin/du", "/usr/bin/find", "/usr/bin/tar"];
    for (const relative of core) await put(path.join(system, relative.slice(1)), "# 核心\n");
    await put(path.join(system, "usr/bin/原来的命令"), "# 原有的\n");
    await put(path.join(system, "usr/lib/原来的库.so"), "lib\n");
    await put(path.join(system, "etc/conf"), "原始设置\n");
    await put(path.join(system, "etc/hosts"), "127.0.0.1 localhost\n");
    await put(path.join(system, "etc/alternatives/java"), "/usr/bin/java\n");
    // Debian 的 /etc/alternatives 里本来就有指向不存在目标的「断链接」；真机上拷回 /etc 时就是被它中断的。
    await fs.symlink("/usr/share/man/ja/man1/which.1.gz", path.join(system, "etc/alternatives/which.ja1.gz"));
    // 按名字排在断链接后面的文件：拷贝要是中断了，它就不会被恢复。
    await put(path.join(system, "etc/zconf"), "最初的设置\n");
    await fs.symlink("/etc/alternatives/java", path.join(system, "usr/bin/java")).catch(() => {});
    await put(path.join(system, "var/lib/dpkg/status"), "Package: base\nStatus: install ok installed\n");
    await put(path.join(system, "var/lib/dpkg/lock"), "");
    await put(path.join(system, "var/cache/debconf/config.dat"), "原始问答\n");
    await fs.mkdir(path.join(system, "opt"), { recursive: true });
    await put(path.join(system, "home/用户/说明.txt"), "hi\n");
    const box = await start(8795, { NAS_SYSTEM_ROOT: system, NAS_STATE_DIR: state, NAS_TOOL_TTL_HOURS: "0" });
    assert.match(box.log(), /底账已记：\d+ 项，另拷了 etc、var\/lib\/dpkg、var\/cache\/debconf/);
    ok("第一次启动先记「底账」：有哪些文件、装了哪些包，并且把系统设置和包的数据库另拷一份");
    const boxClient = await connect(box.base);
    assert.match(await call2(boxClient, "nas_doctor"), /体检结论：好/);
    assert.match(await call2(boxClient, "nas_info"), /装的工具：不会自动清空/);
    // 模拟模型装了东西，装得很糟：新目录、新文件、改了系统设置、把包的数据库和安装问答也改了
    await put(path.join(system, "usr/local/bin/新工具"), "# 新装的\n");
    await put(path.join(system, "opt/kotlinc/bin/kotlinc"), "# 新装的\n");
    await put(path.join(system, "etc/apt/新加的源.list"), "deb http://x\n");
    await put(path.join(system, "home/用户/.cache/下载缓存"), "x".repeat(5000));
    await put(path.join(system, "var/lib/dpkg/info/新包.list"), "/usr/local/bin/新工具\n");
    await fs.writeFile(path.join(system, "etc/conf"), "被安装脚本改过了\n");
    await fs.writeFile(path.join(system, "etc/zconf"), "被改了\n");
    await fs.writeFile(path.join(system, "var/lib/dpkg/status"), "Package: base\nPackage: 坏包 Status: half-installed\n");
    await fs.writeFile(path.join(system, "var/cache/debconf/config.dat"), "被改了\n");
    // 底账不可靠时：绝不动文件
    const manifestFile = path.join(state, "baseline", "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    await fs.writeFile(manifestFile, JSON.stringify({ ...manifest, entries: manifest.entries + 1 }));
    const refusedReset = await fetch(box.base + "/cleanup", { method: "POST", headers: auth });
    assert.equal(refusedReset.status, 409);
    assert.match((await refusedReset.json()).error, /没有重置：底账的文件清单和清单对不上/);
    assert.equal(await exists(path.join(system, "usr/local/bin/新工具")), true, "底账不可靠时不能删任何东西");
    assert.match(await call2(boxClient, "nas_doctor"), /体检结论：需要重建盒子/);
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    ok("底账对不上的时候：重置被拒绝，一个文件都没动，体检直接说「需要重建盒子」");
    const repaired = await (await fetch(box.base + "/repair", { method: "POST", headers: auth })).json();
    assert.equal(repaired.verdict, "好");
    ok("手机设置页上的「修」：能调通，回结论");
    const health = await fetch(box.base + "/health", { headers: auth });
    assert.equal(health.status, 200);
    assert.equal((await fetch(box.base + "/health")).status, 401);
    ok("手机设置页上的「体检」：带钥匙才能问");
    const reset = await call2(boxClient, "nas_doctor", { reset: true });
    assert.match(reset, /· 已经重置回空盒子：卸了 0 个包，删了 \d+ 项，恢复了 etc、var\/lib\/dpkg、var\/cache\/debconf/);
    assert.match(reset, /体检结论：好/);
    for (const gone of ["usr/local", "opt/kotlinc", "etc/apt/新加的源.list", "home/用户/.cache", "var/lib/dpkg/info/新包.list"]) {
        assert.equal(await exists(path.join(system, gone)), false, `${gone} 应该被清掉`);
    }
    assert.equal(await fs.readFile(path.join(system, "etc/conf"), "utf8"), "原始设置\n");
    // 断链接还在、还指向原来的目标；排在它后面的文件也被恢复了（说明拷贝没有中途停下）。
    assert.equal((await fs.lstat(path.join(system, "etc/alternatives/which.ja1.gz"))).isSymbolicLink(), true);
    assert.equal(await fs.readlink(path.join(system, "etc/alternatives/which.ja1.gz")), "/usr/share/man/ja/man1/which.1.gz");
    assert.equal(await fs.readFile(path.join(system, "etc/zconf"), "utf8"), "最初的设置\n");
    assert.equal(await fs.readFile(path.join(system, "var/lib/dpkg/status"), "utf8"), "Package: base\nStatus: install ok installed\n");
    assert.equal(await fs.readFile(path.join(system, "var/cache/debconf/config.dat"), "utf8"), "原始问答\n");
    assert.equal(await exists(path.join(system, "var/lib/dpkg/lock")), true, "dpkg 的锁文件不该被动");
    assert.equal(await fs.readFile(path.join(system, "usr/bin/原来的命令"), "utf8"), "# 原有的\n");
    assert.equal(await fs.readFile(path.join(system, "home/用户/说明.txt"), "utf8"), "hi\n");
    assert.equal(await exists(path.join(system, "opt")), true, "原有的空目录应该还在");
    assert.equal((await fs.lstat(path.join(system, "usr/bin/java"))).isSymbolicLink(), true, "原有的符号链接应该还是符号链接");
    ok("模型要求重置：新装的全删了，系统设置、包的数据库、安装问答都恢复成最初的样子，原有的一个没少；碰到断链接也不中断");
    const boxInfo = await call2(boxClient, "nas_info");
    assert.match(boxInfo, /上次清空：刚刚（模型要求重置）/);
    assert.match(boxInfo, /当时装过的包：（没有通过 apt 装过包）/);
    ok("nas_info 会告诉模型：上次重置过、当时装过什么");
    const setting = await (await fetch(box.base + "/settings", { headers: auth })).json();
    assert.deepEqual(setting.choices, [1, 3, 7, 30, 0]);
    assert.equal(setting.toolTtlHours, 0, "这个实例设的是不自动清");
    const changed = await fetch(box.base + "/settings", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ toolTtlHours: 72 }) });
    assert.equal((await changed.json()).toolTtlHours, 72);
    assert.match(await call2(boxClient, "nas_info"), /装的工具：最后一次使用 72 小时后自动清空/);
    assert.match((await boxClient.client.listTools()).tools.find((tool) => tool.name === "nas_info").description, /72 小时后自动清空/);
    assert.equal((await fetch(box.base + "/settings", { method: "POST", headers: auth, body: JSON.stringify({ toolTtlHours: -1 }) })).status, 400);
    ok("手机设置页上的「工具保留多久」：能看、能改（nas_info 和工具说明立刻跟着变），乱填的被挡回");
    await fs.rm(path.join(system, "bin/bash"));
    const sick = await call2(boxClient, "nas_doctor");
    assert.match(sick, /体检结论：需要重建盒子/);
    assert.match(sick, /❌ 核心命令不见了：\/bin\/bash/);
    assert.match(sick, /建议：这个盒子自己修不好了/);
    await put(path.join(system, "bin/bash"), "# 核心\n");
    assert.match(await call2(boxClient, "nas_doctor"), /体检结论：好/);
    ok("核心命令被删了：体检如实说「需要重建盒子」，并教模型怎么告诉用户");
    const held = jobId(await call2(boxClient, "nas_run", { command: "sleep 30", background: true }));
    assert.equal((await fetch(box.base + "/cleanup", { method: "POST", headers: auth })).status, 409);
    assert.equal((await fetch(box.base + "/repair", { method: "POST", headers: auth })).status, 409);
    await call2(boxClient, "nas_job", { id: held, stop: true });
    await sleep(300);
    assert.equal((await fetch(box.base + "/cleanup", { method: "POST", headers: auth })).status, 200);
    assert.equal((await fetch(box.base + "/repair", { method: "POST", headers: auth })).status, 200);
    ok("有任务在跑时不能重置、不能修（手机那边会收到 409）；空闲后可以");
    await boxClient.client.close();
    await stop(box);
    // 模拟「升级时换了基础镜像」：数据文件夹（底账存在里面）还在，但系统换了。
    await put(path.join(system, "etc/os-release"), "ID=debian\nVERSION_ID=\"13\"\n");
    await put(path.join(system, "usr/bin/新镜像自带的"), "# 新镜像才有\n");
    const box2 = await start(8795, { NAS_SYSTEM_ROOT: system, NAS_STATE_DIR: state, NAS_TOOL_TTL_HOURS: "0" });
    assert.match(box2.log(), /盒子换了镜像：旧底账作废，重新记一份/);
    const box2Client = await connect(box2.base);
    assert.match(await call2(box2Client, "nas_doctor"), /体检结论：好/);
    assert.equal((await fetch(box2.base + "/cleanup", { method: "POST", headers: auth })).status, 200);
    assert.equal(await exists(path.join(system, "usr/bin/新镜像自带的")), true, "换了镜像之后重置，不能把新镜像自带的文件删掉");
    assert.equal((await fetch(box2.base + "/cleanup", { method: "POST", headers: auth })).status, 200);
    ok("升级换了镜像：旧底账自动作废重记，新镜像自带的文件一个不会误删");
    await box2Client.client.close();

    console.log("== 13. 手机长时间不来、任务目录闲置");
    const away = await start(8797, { NAS_KEY_PAGE_MINUTES: "0", NAS_IDLE_STOP_MINUTES: "0.02", NAS_SPACE_IDLE_HOURS: "0.002" });
    const hidden = await (await fetch(away.base + "/")).text();
    assert.ok(!hidden.includes(TOKEN), "过了时间钥匙就不该再出现在网页上");
    assert.match(hidden, /钥匙现在不显示/);
    assert.match(hidden, /把 zcode-nas 这个容器重启一下/);
    assert.equal((await (await fetch(away.base + "/info")).json()).pairingOpen, false);
    assert.equal((await fetch(away.base + "/pair-code")).status, 403);
    ok("NAS_KEY_PAGE_MINUTES=0：网页上不显示钥匙，App 来要配对码也不给，并且告诉它去重启容器");
    const awayClient = await connect(away.base);
    const plain = randomBytes(8 * 1024 * 1024);
    const plainUrl = /(http:\/\/\S+\/ul\/\S+)/.exec(await call2(awayClient, "nas_link", { uploadName: "不限速.bin" }))?.[1];
    const plainStart = Date.now();
    assert.equal((await fetch(plainUrl, { method: "PUT", body: plain })).status, 200);
    const plainSeconds = (Date.now() - plainStart) / 1000;
    assert.equal(sha(await fs.readFile(path.join(away.work, "default", "不限速.bin"))), sha(plain));
    ok(`默认不限速：8 MB 用了 ${plainSeconds.toFixed(1)} 秒`);
    const shortLived = await connect(away.base, { meta: { session_id: "任务X" } });
    const dirX = lastLine(await call2(shortLived, "nas_run", { command: "pwd" }));
    await call2(shortLived, "nas_write", { path: "临时文件.txt", content: "用完就该删\n" });
    assert.equal(await exists(path.join(dirX, "临时文件.txt")), true);
    await shortLived.client.close();
    let vanished = false;
    for (let i = 0; i < 25 && !vanished; i++) { await sleep(1000); vanished = !(await exists(dirX)); }
    assert.ok(vanished, `任务闲置 7 秒（测试值）后，它的目录 ${dirX} 应该被自动删掉`);
    ok("任务闲置后（测试值 7 秒；默认 6 小时）：它的目录自动删掉，不用模型收拾");
    const orphan = jobId(await call2(awayClient, "nas_run", { command: "sleep 600", background: true }));
    await sleep(12_500);
    assert.match(await call2(awayClient, "nas_job", { id: orphan }), /已停止（手机 1 秒没有来联系 NAS）/);
    await awayClient.client.close();
    ok("手机 1.2 秒没来联系（测试值；默认 60 分钟）：后台任务被停掉");

    console.log("== 13b. 配一次长期有效：升级把容器重建，钥匙不变");
    const keepState = path.join(root, "keep-state");
    const first = await start(8793, { NAS_STATE_DIR: keepState, NAS_KEY_PAGE_MINUTES: "0", NAS_TOKEN: TOKEN });
    assert.equal((await fs.readFile(path.join(keepState, "key.txt"), "utf8")).trim(), TOKEN, "启动文件里给的钥匙应该存进数据文件夹");
    await stop(first);
    // 升级：容器重建（内存里的全没了），启动文件里也不再写钥匙——只有数据文件夹还在。
    const upgraded = await start(8793, { NAS_STATE_DIR: keepState, NAS_KEY_PAGE_MINUTES: "0", NAS_TOKEN: "" });
    assert.equal((await fetch(upgraded.base + "/status", { headers: auth })).status, 200, "升级之后，手机原来那把钥匙应该还能用");
    await stop(upgraded);
    // 删掉项目重新建：数据文件夹没了，才是真正的新盒子（换钥匙）。
    const fresh = await start(8793, { NAS_STATE_DIR: path.join(root, "fresh-state"), NAS_KEY_PAGE_MINUTES: "0", NAS_TOKEN: "" });
    assert.equal((await fetch(fresh.base + "/status", { headers: auth })).status, 401, "重新建的项目是新的盒子，旧钥匙不该能用");
    ok("升级（容器重建、数据文件夹还在）：手机不用重新配对；删掉项目重建成新盒子：换钥匙");

    console.log("== 14. 队伍排满、排队超时");
    const lined = await start(8794, { NAS_QUEUE_TIMEOUT_SEC: "3", NAS_MAX_QUEUE: "1" });
    const linedClient = await connect(lined.base);
    const blockers = [];
    for (let i = 0; i < 2; i++) blockers.push(jobId(await call2(linedClient, "nas_run", { command: "sleep 60", background: true })));
    const patient = jobId(await call2(linedClient, "nas_run", { command: "echo 等着的" }));
    assert.ok(patient);
    assert.match(await call2(linedClient, "nas_run", { command: "echo 挤不进的" }), /队伍已经排了 1 个，这次没有接。请在手机上做/);
    ok("队伍排满了：再来的不接，并且直接让模型改在手机上做");
    await sleep(14_000);
    assert.match(await call2(linedClient, "nas_job", { id: patient }), /没有执行（排队超时，没有排上）/);
    assert.equal((await statusOf(lined.base)).jobs.filter((job) => job.status === "queued").length, 0);
    ok("排队超时（测试值 3 秒；默认 10 分钟）：自动作废，如实告诉模型没排上");
    for (const id of blockers) await call2(linedClient, "nas_job", { id, stop: true });
    await linedClient.client.close();
} finally {
    for (const child of started) child.kill("SIGTERM");
    await fs.rm(root, { recursive: true, force: true });
}

/** 调一个工具、把它回的文字拿出来。 */
async function call2(conn, name, args = {}) {
    return conn.call(name, args);
}

console.log(`\nok：${passed} 组检查全部通过`);
