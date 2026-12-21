#!/usr/bin/env node
// 验证媒体工具的文件护栏（1.6.6 返工，docs/1.6.6 的 D1、F6、G5）：
//   1. 路径参数表（engine/media-paths.mjs）和工具说明一字不差：没有漏登记的路径参数；说明和 schema 跟实现对齐；
//   2. 桥（engine/media-bridge.mjs）拒绝：范围外的读写、受保护目录的写、秘密目录的读（含 subtitle_build 的 textFile）、
//      相对路径、带 .. 的、经过 /proc 的、符号链接指向范围外的、out 等于输入、表里没有的参数和工具；拒绝的不发给 :media；
//   3. 桥放行：工作区、Download、系统目录的读；「整个存储」档下范围外但不受保护的可以，受保护的仍然不行；
//   4. 判定函数拿不到：带路径的一律拒绝，media_status / media_cancel 照常；
//   5. 超时、MCP 连接断开：给 :media 发 cancel；
//   6. 登记 ZCode 配置：配置读不出来时不登记、文件一个字节不动；免确认清单只有只读的那几个；
//   7. MCP（engine/media-mcp.mjs）：说明照实现写（像素上限、aspect、offsetMs）；相对路径解析成绝对路径（开头的 ~、$TMPDIR 先展开）、
//      framesDir 展开成 frames[]、不给 out 时的默认位置、preview 发成图片内容、多写的参数不带去桥但在应答里提醒；
//   8. 打包脚本带着 media-paths.mjs。
//
//   source tools/env.sh && node tools/test-media-bridge.mjs
//
// 全部在开发机上跑：起真的桥、起真的工具服务进程，自己扮演 :media 进程和界面进程。
// 开发机上没有安卓那些目录（/data/local/tmp、/storage/emulated/0/Download、/system）：判定函数按路径字面判，
// 不存在的路径和真机上一样按范围算。真机上拦不拦得住、有没有误伤，要另做设备上的用例（见 docs/1.6.6 第一节）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { MCP_SERVER_NAME, MEDIA_TOOLS, MCP_SERVER_TIMEOUT_MS, START_TIMEOUT_MS, startMediaBridge } from "../engine/media-bridge.mjs";
import { MEDIA_PATHS, collectPaths, vttSideCar } from "../engine/media-paths.mjs";
import { zcodeConfigPath } from "../engine/zcode-config.mjs";

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  let timer;
  return Promise.resolve()
    .then(() => Promise.race([
      body(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("这一组 20 秒没有跑完（卡住了？）")), 20_000);
      }),
    ]))
    .then(() => console.log(`  ok  ${name}`))
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    })
    .finally(() => clearTimeout(timer));
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(condition, ms = 5000, what = "条件") {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`等了 ${ms} 毫秒：${what}`);
    await delay(5);
  }
}

// ── 开发机上照 App 的目录摆一套 ─────────────────────────────────────────────
const engineDir = resolve(import.meta.dirname, "..", "engine");
/** :media 执行器的源码（只读，不改）：工具说明里那几个数字和做法要和它对得上，测试直接拿它的原文核对。 */
const kotlinDir = resolve(import.meta.dirname, "..", "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine");
const root = realpathSync(mkdtempSync(join(tmpdir(), "zc-media-")));
const appDir = join(root, "app");
const home = join(appDir, "files", "home");
const workspace = join(home, ".zcode", "workspace", "ws");
/** App 目录之外（别的 App 的目录、/data/local/tmp 那一类，只是开发机上真有这么个目录）。 */
const outside = join(root, "outside");
const W = (...parts) => join(workspace, ...parts);
const P = {
  prefs: join(appDir, "shared_prefs", "engine.xml"),
  creds: join(appDir, "files", "cli-home", "libtv", "credentials.json"),
  guardRules: join(appDir, "files", "run", "guard-rules.json"),
  engineCode: join(appDir, "files", "engine", "x.js"),
  cliBin: join(appDir, "files", "cli", "x"),
  clip: W("clip.mp4"),
  jpg: W("photo.jpg"),
};
for (const dir of [workspace, join(outside, "frames"), ...[P.prefs, P.creds, P.guardRules, P.engineCode, P.cliBin].map(dirname), join(appDir, "cache")]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(P.prefs, "<map><string name=\"api_key\">TEST-ONLY-not-a-real-key</string></map>");
writeFileSync(P.creds, "{\"token\":\"TEST-ONLY-not-a-real-token\"}");
writeFileSync(P.guardRules, "{}");
writeFileSync(P.engineCode, "// 引擎代码");
writeFileSync(P.clip, "clip");
writeFileSync(P.jpg, "jpg");
// 工作区里的符号链接：指向秘密目录、指向范围外、指向工作区自己的文件、指向 /proc。
symlinkSync(P.prefs, W("leak.txt"));
symlinkSync(dirname(P.creds), W("creds"));
symlinkSync(outside, W("escape"));
symlinkSync(P.clip, W("same-clip.mp4"));
symlinkSync("/proc/self/cwd/x", W("plink"));
symlinkSync(dirname(P.creds), W("sub.vtt"));

const SCOPE_DOWNLOADS = { ZCODE_P26_APP_DIR: appDir, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home };
const SCOPE_STORAGE = { ...SCOPE_DOWNLOADS, ZCODE_P26_FILE_SCOPE: "storage" };
/** 测试里把各个时限缩短（正式的是 90 秒那一级）。 */
const WAIT_MS = 400;
const SHORT_TIMEOUTS = { defaultMs: 60_000, maxMs: 600_000, marginMs: 150 };

const bridges = [];
/** 起一个桥：每个有自己的 home（各写各的 ZCode 配置）。给了 [configFile] 就先把它写成 ZCode 配置（造坏文件用）。 */
async function startBridge({ name, env = SCOPE_DOWNLOADS, timeouts, dir = engineDir, configFile, before } = {}) {
  const home = join(root, "homes", name);
  if (configFile !== undefined) {
    mkdirSync(dirname(zcodeConfigPath(home)), { recursive: true });
    writeFileSync(zcodeConfigPath(home), configFile);
  }
  // 起桥之前想在这个 home 里再摆点什么（比如让写回失败），用 [before]。
  if (before) before(home);
  const lines = [];
  const server = await startMediaBridge({
    home,
    nodeBin: process.execPath,
    engineDir: dir,
    env,
    log: (line) => lines.push(String(line)),
    startTimeoutMs: WAIT_MS,
    timeouts,
  });
  bridges.push(server);
  return { server, lines, home };
}

const peers = [];
/** 扮一个连上桥的角色（假的 :media 进程、界面进程、或者自己连上来的 MCP）。 */
function peer(server, role, token = server.token) {
  const socket = createConnection(server.port, "127.0.0.1");
  socket.setEncoding("utf8");
  const messages = [];
  let buffer = "";
  let closed = false;
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) messages.push(JSON.parse(line));
    }
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    closed = true;
  });
  peers.push(socket);
  return {
    socket,
    messages,
    get closed() {
      return closed;
    },
    send: (message) => socket.write(`${JSON.stringify(message)}\n`),
    async ready() {
      socket.write(`${JSON.stringify({ kind: "hello", role, token })}\n`);
      await until(() => closed || messages.length > 0, 5000, `${role} 的欢迎消息`);
      if (closed) return false;
      assert.deepEqual(messages.shift(), { kind: "welcome" });
      return true;
    },
    close: () => socket.destroy(),
    /** 等到一条这种类型（并且 [matches] 认可）的消息，取出来。按 id 对上，不取「下一条」。 */
    async take(kind, matches = () => true) {
      const wanted = (message) => message.kind === kind && matches(message);
      await until(() => messages.some(wanted), 5000, `${role} 收到 ${kind}`);
      return messages.splice(messages.findIndex(wanted), 1)[0];
    },
    of: (kind) => messages.filter((message) => message.kind === kind),
  };
}

let nextId = 1;
/**
 * MCP 那头发一条命令，等桥给的结果（5 秒没有结果就当卡住了）。返回的 promise 上带着这条命令的 id：
 * 假的 :media 那头按它认出自己那一条。
 */
function command(mcp, tool, args) {
  const id = `t${nextId++}`;
  const pending = new Promise((done, reject) => {
    mcp.send({ kind: "cmd", id, tool, args });
    const giveUp = setTimeout(() => {
      clearInterval(timer);
      reject(new Error(`等了 5 秒：桥没有回 ${tool}（${JSON.stringify(args)}）的结果`));
    }, 5000);
    const timer = setInterval(() => {
      const at = mcp.messages.findIndex((message) => message.kind === "result" && message.id === id);
      if (at === -1) return;
      clearInterval(timer);
      clearTimeout(giveUp);
      done({ id, ...mcp.messages.splice(at, 1)[0] });
    }, 5);
  });
  pending.id = id;
  return pending;
}

/** 发一条命令，由假的 :media 回一个成功的结果：两边看到的都交回来。 */
async function forwarded(mcp, media, tool, args, result = { out: "产物" }) {
  const pending = command(mcp, tool, args);
  const cmd = await media.take("cmd", (message) => message.id === pending.id);
  media.send({ kind: "result", id: cmd.id, ok: true, result });
  const reply = await pending;
  assert.equal(reply.ok, true, "放行的命令结果要照回");
  assert.deepEqual(reply.result, result);
  return cmd;
}

/** 发一条命令，等桥的拒绝；同时确认假的 :media 什么都没收到。 */
async function refused(mcp, media, tool, args) {
  const reply = await command(mcp, tool, args);
  if (media) {
    await delay(60); // 真转发的话这时候已经到了
    const leaked = [...media.of("cmd"), ...media.of("cancel")];
    // 漏出去了：先替假的 :media 应答，别让这条没人应答的命令把后面的组也拖垮（那才是这一条要报的错）。
    for (const message of leaked) if (message.kind === "cmd") media.send({ kind: "result", id: message.id, ok: true, result: {} });
    assert.deepEqual(leaked, [], `被拒的命令不能发给 :media（${tool} ${JSON.stringify(args)}）`);
  }
  assert.equal(reply.ok, false);
  assert.equal(reply.error.code, "denied", JSON.stringify(reply));
  return reply;
}

/** 拒绝的原因里要有这几段话。 */
function says(reply, ...parts) {
  for (const part of parts) assert.ok(reply.error.message.includes(part), `拒绝原因里要有「${part}」，实际是：${reply.error.message}`);
}

const children = [];
/** 假的 TMPDIR：照真机的样子放在 App 的缓存目录下（EngineEnv.kt 给的就在 App 目录里）。故意带结尾的斜杠——展开之后不能出现双斜杠。 */
const TMPDIR = `${join(appDir, "cache", "tmp")}/`;
/**
 * 起一个真的工具服务进程（engine/media-mcp.mjs）：当前目录是假的项目目录，桥是真的。
 * HOME 给的是假的主目录（在 App 目录里，和真机一样）。[without] 里写 "TMPDIR" 就不给这个变量（造「环境里没有 TMPDIR」）。
 */
function startMcp(server, extraEnv = {}, { without = [] } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_OPTIONS" && !without.includes(key)));
  // [without] 里点名不要的（比如 TMPDIR）就不给：环境里有没有它，工具服务的做法不一样。
  if (!without.includes("TMPDIR")) env.TMPDIR = TMPDIR;
  env.HOME = home;
  env.ZCODE_MEDIA_BRIDGE_PORT = String(server.port);
  env.ZCODE_MEDIA_BRIDGE_TOKEN = server.token;
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, [join(engineDir, "media-mcp.mjs")], { cwd: workspace, env, stdio: ["pipe", "pipe", "pipe"] });
  children.push(child);
  const replies = [];
  const errors = [];
  child.stderr.on("data", (chunk) => errors.push(String(chunk)));
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
    let newline;
    while ((newline = out.indexOf("\n")) !== -1) {
      const line = out.slice(0, newline).trim();
      out = out.slice(newline + 1);
      if (line !== "") replies.push(JSON.parse(line));
    }
  });
  const request = (message) => new Promise((done, reject) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const deadline = setTimeout(() => reject(new Error(`工具服务没有回 ${message.method}`)), 8000);
    const tick = () => {
      const index = replies.findIndex((reply) => reply.id === message.id);
      if (index === -1) return setTimeout(tick, 20);
      clearTimeout(deadline);
      done(replies.splice(index, 1)[0]);
    };
    tick();
  });
  return { child, replies, errors, request };
}

/**
 * 一张最小的 8×8 灰度基线 JPEG（143 字节），:media 给模型看的小图就用它扮。
 * 按字节拼出来（不抄一长串 base64，抄错一位看不出来）：一张量化表、最简的哈夫曼表、一个只有直流分量的块。
 * 开发机上用 sips 核过：认得出是 8×8 的 JPEG。
 */
function tinyJpeg() {
  const quants = Buffer.alloc(64, 1);
  /** 哈夫曼表的「各个长度的码有几个」：长度 2 的 [count] 个，别的长度没有。 */
  const counts = (count) => Buffer.from([0, count, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    Buffer.from([0xff, 0xdb, 0x00, 0x43, 0x00]), quants, // DQT
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00]), // SOF0：8×8，一个分量
    Buffer.from([0xff, 0xc4, 0x00, 0x15, 0x00]), counts(2), Buffer.from([0x00, 0x01]), // DHT：直流表
    Buffer.from([0xff, 0xc4, 0x00, 0x15, 0x10]), counts(2), Buffer.from([0x00, 0x01]), // DHT：交流表
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), // SOS
    Buffer.from([0x0f]), // 直流 0（码 00）+ 块结束（码 00）+ 补位
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
}
const TINY_JPEG = tinyJpeg();

let media = null;
let ui = null;
let mcp = null;
let mcpProcess = null;
try {
  const A = await startBridge({ name: "downloads" });
  media = peer(A.server, "media");
  assert.equal(await media.ready(), true);
  mcp = peer(A.server, "mcp");
  assert.equal(await mcp.ready(), true);
  mcpProcess = startMcp(A.server);

  // ── 1. 路径参数表 ────────────────────────────────────────────────────────
  await test("路径参数表：逐个工具核对待办里那张表（读什么、写什么）", () => {
    const spec = {
      media_info: [["path"], []],
      image_convert: [["path"], ["out"]],
      image_edit: [["path", "paths[]"], ["out"]],
      image_frames: [["path"], ["out"]],
      video_probe: [["path"], []],
      video_frames: [["path"], ["out"]],
      video_make: [["frames[]", "audio"], ["out"]],
      video_edit: [["path", "paths[]"], ["out"]],
      video_verify: [["path"], []],
      audio_probe: [["path"], ["waveformOut"]],
      audio_extract: [["path"], ["out"]],
      audio_mux: [["video", "audio"], ["out"]],
      audio_edit: [["path", "paths[]", "mix[]"], ["out"]],
      subtitle_build: [["textFile", "srtFile"], ["out"]],
      subtitle_burn: [["video", "srt"], ["out"]],
      media_status: [[], []],
      media_cancel: [[], []],
    };
    assert.deepEqual(Object.keys(MEDIA_PATHS).sort(), Object.keys(spec).sort());
    for (const [tool, [read, write]] of Object.entries(spec)) {
      assert.deepEqual(MEDIA_PATHS[tool].read, read, `${tool} 读的路径`);
      assert.deepEqual(MEDIA_PATHS[tool].write, write, `${tool} 写的路径`);
    }
    assert.equal(MEDIA_PATHS.video_make.expand.framesDir, "frames", "framesDir 由 MCP 展开成 frames");
  });

  await test("路径参数表和工具说明一字不差：每个参数都在表里，名字像路径的都登记成了路径；工具名单和桥的一致", async () => {
    const listed = await mcpProcess.request({ id: 1, method: "tools/list" });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    assert.deepEqual(Object.keys(tools).sort(), Object.keys(MEDIA_PATHS).sort(), "两边的工具名单要一致");
    assert.deepEqual(
      [...MEDIA_TOOLS].sort(),
      Object.keys(MEDIA_PATHS).filter((tool) => tool !== "media_status" && tool !== "media_cancel").sort(),
      "桥里那 15 个处理工具要和表里的一致",
    );
    const pathLike = ["path", "out", "video", "audio", "srt", "textFile", "srtFile", "waveformOut", "paths", "frames", "mix", "framesDir"];
    for (const [name, tool] of Object.entries(tools)) {
      const table = MEDIA_PATHS[name];
      const paths = [...table.read, ...table.write].map((field) => field.replace(/\[\]$/, ""));
      const expected = [...new Set([...paths, ...table.plain, ...Object.keys(table.expand)])].sort();
      assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), expected, `${name}：说明里的参数和表里登记的对不上`);
      // 名字像路径的参数：只能是读 / 写的路径，或者由 MCP 展开的目录；不许登记成「不是路径」。
      for (const field of pathLike) {
        if (!Object.hasOwn(tool.inputSchema.properties, field)) continue;
        assert.ok(paths.includes(field) || Object.hasOwn(table.expand, field), `${name}：${field} 像路径，却没有登记成路径`);
        assert.ok(!table.plain.includes(field), `${name}：${field} 不能登记成「不是路径」`);
      }
      // 不写 out 的工具，表里就不该有 out（反过来也一样）。
      assert.equal(table.write.includes("out"), Object.hasOwn(tool.inputSchema.properties, "out"), `${name}：out 两边要一致`);
    }
  });

  await test("工具说明和 schema 跟实现对齐（待办里逐条列的那几处）", async () => {
    const listed = await mcpProcess.request({ id: 2, method: "tools/list" });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    const props = (name) => tools[name].inputSchema.properties;
    const whole = (name) => JSON.stringify(tools[name]);
    const PATH_WORDS = "绝对路径，或者相对当前项目目录的路径";
    const OUT_WORDS = ".zcode/artifacts/media/";
    for (const [name, tool] of Object.entries(tools)) {
      const table = MEDIA_PATHS[name];
      const paths = [...table.read, ...table.write].map((field) => field.replace(/\[\]$/, ""));
      for (const [field, property] of Object.entries(tool.inputSchema.properties)) {
        if (!paths.includes(field) && !Object.hasOwn(table.expand, field)) continue; // 只管路径参数
        assert.ok(property.description.includes(PATH_WORDS), `${name}.${field}：路径的说法要统一，实际是「${property.description}」`);
        if (field === "out") assert.ok(property.description.includes(OUT_WORDS), `${name}.out：要说明默认放在哪，实际是「${property.description}」`);
      }
      // 旧说法不许再有：相对「工作区」、产物放「会话目录」。
      assert.ok(!whole(name).includes("相对当前工作区"), `${name}：还有「相对当前工作区」的旧说法`);
      assert.ok(!whole(name).includes("artifacts/<会话ID>"), `${name}：还有「会话产物目录」的旧说法`);
    }
    // video_frames：没有「去重」和 sheet；说的是离那个时刻最近的一帧；times / columns；count 上限 24。
    assert.ok(!whole("video_frames").includes("去重"));
    assert.equal(Object.hasOwn(props("video_frames"), "sheet"), false);
    assert.match(tools.video_frames.description, /最近的一帧/);
    assert.match(tools.video_frames.description, /联系表/);
    assert.match(tools.video_frames.description, /times/);
    assert.match(tools.video_frames.description, /columns/);
    assert.equal(props("video_frames").count.maximum, 24);
    // image_frames：没有 count；说的是只能取到第一帧。
    assert.equal(Object.hasOwn(props("image_frames"), "count"), false);
    assert.match(tools.image_frames.description, /第一帧/);
    // video_edit：没有 precise；总会重新编码；maxBytes 的说法。（scale 的档位和默认封顶在后面「三个视频工具的说明」那一组。）
    assert.equal(Object.hasOwn(props("video_edit"), "precise"), false);
    assert.match(tools.video_edit.description, /总会重新编码/);
    assert.match(props("video_edit").maxBytes.description, /fits: false/);
    // video_make：framesDir 留着（由 MCP 展开）；宽高不给按第一帧的尺寸。
    assert.ok(Object.hasOwn(props("video_make"), "framesDir"));
    assert.match(tools.video_make.description, /一个目录/);
    for (const field of ["width", "height"]) assert.match(props("video_make")[field].description, /第一帧的尺寸/);
    // image_edit：调色、模糊半径、拼接。
    for (const field of ["brightness", "contrast", "saturation", "blurRadius", "paths", "layout", "columns"]) {
      assert.ok(Object.hasOwn(props("image_edit"), field), `image_edit 缺 ${field}`);
    }
    assert.deepEqual(props("image_edit").layout.enum, ["vertical", "horizontal", "grid"]);
    assert.equal(props("image_edit").blurRadius.maximum, 40);
    // audio_edit：mix 的每一项只有 { path, volume } 一种写法——不用 anyOf（有的模型服务商解析工具说明时不认它，整个工具登记不上）；
    // offsetMs；归一、重采样的说法。
    const mixItem = props("audio_edit").mix.items;
    assert.equal(mixItem.type, "object");
    assert.equal(Object.hasOwn(mixItem, "anyOf"), false, "参数说明里不许用 anyOf / oneOf");
    assert.deepEqual(mixItem.required, ["path"]);
    assert.deepEqual(Object.keys(mixItem.properties).sort(), ["path", "volume"]);
    assert.equal(Object.values(tools).some((tool) => JSON.stringify(tool.inputSchema).includes('"anyOf"') || JSON.stringify(tool.inputSchema).includes('"oneOf"')), false, "哪个工具的参数说明里都不许有 anyOf / oneOf");
    assert.ok(Object.hasOwn(props("audio_edit"), "offsetMs"));
    assert.match(props("audio_edit").normalize.description, /按峰值/);
    assert.match(tools.audio_edit.description, /线性插值/);
    // 1.7.2：内置图像工具做不到的格式 / 能力指路外置 ImageMagick；音频重采样指路外置 ffmpeg 的 soxr。
    for (const name of ["image_convert", "image_edit", "image_frames"]) assert.ok(tools[name].description.includes("ImageMagick"), `${name} 的说明里要有外置 ImageMagick 的指路`);
    assert.ok(tools.audio_edit.description.includes("soxr"), "audio_edit 的说明里要有外置 ffmpeg 高质量重采样的指路");
    // subtitle_build：srtFile、shiftMs、durationMs；断句和读速的规矩。
    for (const field of ["srtFile", "shiftMs", "durationMs", "vtt"]) assert.ok(Object.hasOwn(props("subtitle_build"), field), `subtitle_build 缺 ${field}`);
    for (const words of ["4.5 字/秒", "12 字符/秒", "0.8–7 秒", "0.2 秒", "16 个汉字宽", "不超过 10", "标点处断行"]) {
      assert.ok(tools.subtitle_build.description.includes(words), `subtitle_build 的说明缺「${words}」`);
    }
    // 「图片能处理多大」那一段留在每个图片工具的说明里。
    for (const name of ["media_info", "image_convert", "image_edit", "image_frames"]) assert.ok(tools[name].description.includes("图片能处理多大"), `${name} 缺像素上限的说明`);
    // 不给 out 就有默认位置：没有任何工具再把 out 列为必填。
    for (const tool of Object.values(tools)) assert.ok(!(tool.inputSchema.required || []).includes("out"), `${tool.name}：out 不该必填`);
  });

  await test("像素上限的说明照实现写：解码封顶 1200 万、超过的自动先缩小再做；2400 万只管往大放、拼接的整张图、做视频的每一帧", async () => {
    const listed = await mcpProcess.request({ id: nextId++, method: "tools/list" });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    const notes = new Set();
    // 像素那一段的结尾；有的工具在它后面还接着一句自己的话（image_convert），不算进来。
    const end = "不超过 2400 万像素。";
    for (const name of ["media_info", "image_convert", "image_edit", "image_frames"]) {
      const at = tools[name].description.indexOf("图片能处理多大");
      const stop = tools[name].description.indexOf(end, at);
      assert.ok(at !== -1 && stop !== -1, `${name} 缺像素上限的说明，或者它的结尾变了：${tools[name].description}`);
      notes.add(tools[name].description.slice(at, stop + end.length));
    }
    assert.equal(notes.size, 1, "四个图片工具用的是同一段话");
    const note = [...notes][0];
    for (const words of ["只读文件头，不解码", "1200 万像素以内按原尺寸做", "自动先缩小", "缩到 1200 万以内", "也是在缩小后的那张图上做", "原图 X 万像素，已按 Y 万像素处理", "不超过 2400 万像素"]) {
      assert.ok(note.includes(words), `像素上限的说明缺「${words}」：${note}`);
    }
    // 和实现对不上的旧说法：1200–2400 万按原尺寸做、旋转翻转先问用户、到 2400 万才缩。
    for (const stale of ["1200–2400 万", "旋转翻转先问用户", "超过 2400 万默认先缩到"]) assert.ok(!note.includes(stale), `像素上限的说明里还有旧说法「${stale}」：${note}`);
    // 数字以代码为准：ImageMath.kt 里解码的封顶（SAFE_PIXELS）和它的两倍。那边改了，这段话要跟着改。
    // 只钉数字和「解码按这个封顶采样」这一个调用，不钉别的结构（那边重构得很勤）。
    const imageMath = readFileSync(join(kotlinDir, "ImageMath.kt"), "utf8");
    const executor = readFileSync(join(kotlinDir, "MediaTools.kt"), "utf8");
    const safePixels = /const val SAFE_PIXELS: Long = ([\d_]+)L/.exec(imageMath);
    assert.ok(safePixels, "ImageMath.kt 里找不到 SAFE_PIXELS：解码的封顶换了写法的话，这里的读法要跟着改");
    const wan = Number(safePixels[1].replace(/_/g, "")) / 10_000;
    assert.ok(note.includes(`${wan} 万像素以内按原尺寸做`) && note.includes(`缩到 ${wan} 万以内`), `说明里的封顶应当是 ${wan} 万：${note}`);
    assert.ok(note.includes(`不超过 ${wan * 2} 万像素`), `说明里往大放的上限应当是 ${wan * 2} 万：${note}`);
    // 2400 万在实现里管的三处：decodeScaled 不另给上限、一律按 SAFE_PIXELS 采样；往大放和每一帧查的是它的两倍；拼接的整张图也是两倍。
    assert.match(executor, /ImageSampling\.sampleSizeFor\(bounds\.outWidth, bounds\.outHeight, maxEdge\)/, "decodeScaled 的采样换了写法（或者另给了像素上限）：说明里「解码封顶」那句要跟着核");
    assert.match(executor, /ImageSampling\.SAFE_PIXELS \* 2/, "往大放、每一帧的上限不再是 SAFE_PIXELS 的两倍：说明里那句要跟着改");
    const stitch = /maxPixels: Long = ([\d_]+)L/.exec(imageMath);
    assert.equal(stitch && Number(stitch[1].replace(/_/g, "")) / 10_000, wan * 2, "拼接整张图的上限（StitchPlan.compute 的 maxPixels）和说明里的对不上");
  });

  await test("参数说明照实现：aspect 是加黑边、不裁画面（给了 scale 就不起作用）；offsetMs 是混音各路共用、按成品的时间轴算", async () => {
    const listed = await mcpProcess.request({ id: nextId++, method: "tools/list" });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    const props = (name) => tools[name].inputSchema.properties;
    assert.ok(!JSON.stringify(tools.video_edit).includes("裁切"), `video_edit 的说明里不该再说「裁切」：${tools.video_edit.description}`);
    for (const words of ["加黑边", "不裁画面", "和 scale 同时给时只按 scale 来"]) {
      assert.ok(props("video_edit").aspect.description.includes(words), `aspect 的说明缺「${words}」：${props("video_edit").aspect.description}`);
    }
    assert.ok(!JSON.stringify(tools.audio_edit).includes("第二路"), `audio_edit 的说明里不该再说「第二路」：${props("audio_edit").offsetMs.description}`);
    for (const words of ["各路", "成品的时间轴", "共用", "负数"]) {
      assert.ok(props("audio_edit").offsetMs.description.includes(words), `offsetMs 的说明缺「${words}」：${props("audio_edit").offsetMs.description}`);
    }
    // 实现那头（MediaTools.kt）：改比例用的是「缩到放得下」（LAYOUT_SCALE_TO_FIT，加边不裁），不是「填满」（裁切）。
    // 实现改了，上面的说明要一起改。这里只钉说明里写到的那个模式，不钉代码的结构（那边重构得很勤）。
    const executor = readFileSync(join(kotlinDir, "MediaTools.kt"), "utf8");
    assert.match(executor, /createForAspectRatio\([^()]*Presentation\.LAYOUT_SCALE_TO_FIT\)/, "改比例不再是 LAYOUT_SCALE_TO_FIT（加边不裁）：aspect 的说明要跟着改");
    assert.doesNotMatch(executor, /createForAspectRatio\([^()]*LAYOUT_SCALE_TO_FILL/, "改比例用上了 LAYOUT_SCALE_TO_FILL（裁切）：aspect 的说明要跟着改");
  });

  await test("video_edit / video_make / subtitle_burn 的说明照实现写：默认按 1080p 封顶、scale 的档位、返回里的 width / height / note、变速音调会变、fontSize 同比例缩小", async () => {
    const listed = await mcpProcess.request({ id: nextId++, method: "tools/list" });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    const props = (name) => tools[name].inputSchema.properties;
    const whole = (name) => JSON.stringify(tools[name]);
    // 实现那头只钉说明里写到的数字和模式，不钉代码的结构（那边重构得很勤）；实现改了，说明要跟着改。
    const videoMath = readFileSync(join(kotlinDir, "VideoMath.kt"), "utf8");
    const executor = readFileSync(join(kotlinDir, "MediaTools.kt"), "utf8");
    const videoEdit = executor.slice(executor.indexOf("private fun videoEdit("), executor.indexOf("private fun videoVerify("));
    const videoMake = executor.slice(executor.indexOf("private fun videoMake("), executor.indexOf("private fun videoEdit("));
    const subtitleBurn = executor.slice(executor.indexOf("private fun subtitleBurn("), executor.indexOf("private class SubtitleOverlay("));

    // ── 默认按 1080p 封顶（VideoMath.kt 的 MAX_OUTPUT_EDGE；三个工具各走一处）──
    const maxEdge = /const val MAX_OUTPUT_EDGE = (\d+)/.exec(videoMath);
    assert.ok(maxEdge, "VideoMath.kt 里找不到 MAX_OUTPUT_EDGE：封顶换了写法的话，这里的读法要跟着改");
    const edge = maxEdge[1];
    for (const name of ["video_edit", "video_make", "subtitle_burn"]) {
      assert.ok(tools[name].description.includes("默认按 1080p 封顶"), `${name}：说明里要写「默认按 1080p 封顶」`);
      // 只看工具说明本身：参数说明里本来就可能出现 note 这个词，按整份 JSON 找的话撤掉说明里的那句也不会红。
      for (const words of ["width / height", "note"]) assert.ok(tools[name].description.includes(words), `${name}：工具说明里要提到返回里的 ${words}`);
      assert.ok(whole(name).includes(edge), `${name}：封顶的边长应当是 ${edge}`);
    }
    assert.ok(whole("video_edit").includes(`超过 ${edge}`) && whole("subtitle_burn").includes(`超过 ${edge}`), `video_edit、subtitle_burn 要写「长边超过 ${edge} 的缩到 ${edge}」`);
    assert.match(videoMath, /已按 1080p 输出/, "封顶那句回话不是「已按 1080p 输出」了：三个工具的说明要跟着改");
    for (const words of ["已按 1080p 输出", "没认出来", "没让它变小"]) assert.ok(whole("video_edit").includes(words), `video_edit：说明里要提「${words}」`);
    assert.match(videoMath, /没认出来/);
    assert.match(videoMath, /没让它变小/);
    assert.ok(whole("subtitle_burn").includes("已按 1080p 输出"), "subtitle_burn 的说明里要提封顶时回话里的那句");
    assert.match(videoEdit, /VideoSizing\.firstStep\(/, "videoEdit 不走 firstStep 了：默认封顶的说法要跟着核");
    assert.match(subtitleBurn, /VideoSizing\.capped\(/, "subtitleBurn 不封顶了：它的说明要跟着改");
    assert.match(videoMake, /VideoSizing\.cappedBox\(/, "videoMake 的框不封顶了：width / height 的说明要跟着改");

    // ── scale 的档位：说明里列的和 VideoMath.kt 里 scaleTarget 认的一模一样 ──
    const scaleBody = videoMath.slice(videoMath.indexOf("fun scaleTarget("), videoMath.indexOf("fun shortSideAtMost("));
    const levels = [...scaleBody.matchAll(/"([0-9a-z]+)"(?:, "([0-9a-z]+)")? -> \d+/g)].flatMap((match) => [match[1], match[2]].filter(Boolean)).sort();
    assert.ok(levels.length >= 5, `VideoMath.kt 里 scaleTarget 的档位读不出来（读到了 ${levels.length} 个）：档位换了写法的话，这里的读法要跟着改`);
    const scale = props("video_edit").scale.description;
    const written = /写档位（([^）]+)）/.exec(scale);
    assert.ok(written, `scale 的说明里要有「写档位（…）」这一串：${scale}`);
    assert.deepEqual(written[1].split(" / ").sort(), levels, "scale 的说明里列的档位和实现认的对不上");
    for (const words of ["短边", "不放大", "不裁不变形", "宽x高", "加黑边", "默认按 1080p 输出"]) assert.ok(scale.includes(words), `scale 的说明缺「${words}」：${scale}`);
    assert.ok(!scale.includes("等比缩小到短边为 720 / 1080"), `scale 还是只写了 720 / 1080 两档：${scale}`);
    assert.match(videoEdit, /scaleSpec\.isBlank\(\)/, "给了 scale 就不看 aspect 了：aspect 的说明要跟着改");
    for (const field of ["width", "height"]) {
      for (const words of ["一起给", "加黑边", `${edge}`, "第一帧的尺寸"]) assert.ok(props("video_make")[field].description.includes(words), `video_make.${field} 缺「${words}」`);
    }
    // video_make 的时长和码率：只有「帧数不超过 fps × 120」这一条上限（没有 60 秒的默认值）；不给码率用编码器的默认值。
    const seconds = /frames\.size > fps \* (\d+)/.exec(videoMake);
    assert.ok(seconds, "videoMake 的时长上限换了写法：fps 的说明要跟着核");
    assert.ok(whole("video_make").includes(`最长 ${seconds[1]} 秒`) && whole("video_make").includes(`fps × ${seconds[1]}`), `video_make 要写最长 ${seconds[1]} 秒`);
    assert.ok(!whole("video_make").includes("60 秒"), "video_make 没有 60 秒的默认上限，说明里别写");
    assert.ok(props("video_make").bitrate.description.includes("编码器的默认值"), `bitrate 不给时用的是编码器的默认值：${props("video_make").bitrate.description}`);

    // ── 变速：声音和画面一起变，音调会跟着变（MediaTools.kt：setSpeed，不走废弃的 SpeedChangeEffect）──
    const speed = props("video_edit").speed.description;
    for (const words of ["声音和画面一起变", "音调会跟着变", "不保持音高"]) assert.ok(speed.includes(words), `speed 的说明缺「${words}」：${speed}`);
    // 变速那一句是 EditedMediaItem.Builder 里的 apply { … setSpeed(speedProvider) }，不是带点号的链式调用。
    assert.match(videoEdit, /setSpeed\(speedProvider\)/, "变速不走 setSpeed 了：speed 的说明要跟着核");
    assert.doesNotMatch(videoEdit, /SpeedChangeEffect\(/, "变速又走回 SpeedChangeEffect 了：speed 的说明要跟着核");
    const speedRange = /coerceIn\((\d+\.\d+)f, (\d+)f\)/.exec(videoEdit);
    assert.ok(speedRange && speed.includes(`${speedRange[1]}–${speedRange[2]}`), `变速的范围是 ${speedRange ? `${speedRange[1]}–${speedRange[2]}` : "读不出来"}，speed 的说明要对上：${speed}`);

    // ── subtitle_burn：画面被缩小时 fontSize 按同样的比例缩小；不给按画面高度的 5% ──
    const fontSize = props("subtitle_burn").fontSize.description;
    for (const words of ["同样的比例缩小", "画面高度的 5%"]) assert.ok(fontSize.includes(words), `fontSize 的说明缺「${words}」：${fontSize}`);
    assert.match(subtitleBurn, /给的字号按同样的比例缩小了/, "封顶时不再缩字号了：fontSize 的说明要跟着改");
    // 默认字号在叠加层的 onDraw 里（SubtitleOverlay），不在 subtitleBurn 那一段。
    assert.match(executor, /\(height \* 0\.05f\)/, "不给 fontSize 时的默认值不再是画面高度的 5%：说明要跟着改");

    // ── video_edit 的 maxBytes：还超就再缩到 RETRY_SCALES 里的各档各试一遍 ──
    const retries = /RETRY_SCALES = listOf\(([^)]*)\)/.exec(executor);
    assert.ok(retries, "MediaTools.kt 里找不到 RETRY_SCALES：maxBytes 的说明要跟着核");
    for (const spec of [...retries[1].matchAll(/"([^"]+)"/g)].map((match) => match[1])) assert.ok(props("video_edit").maxBytes.description.includes(spec), `maxBytes 的说明里要提再缩到 ${spec}`);
  });

  await test("技能（engine/skills/media/SKILL.md）里这几处和工具说明、实现对得上", async () => {
    const skill = readFileSync(join(engineDir, "skills", "media", "SKILL.md"), "utf8");
    const listed = await mcpProcess.request({ id: nextId++, method: "tools/list" });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    // 默认按 1080p 封顶、回话里的那句、scale 的档位（和工具说明里列的一致）。
    for (const words of ["默认按 1080p 封顶", "已按 1080p 输出", "音调会跟着变", "同样的比例缩小", "照原文转告用户"]) {
      assert.ok(skill.includes(words), `技能里缺「${words}」`);
    }
    const levels = /写档位（([^）]+)）/.exec(tools.video_edit.inputSchema.properties.scale.description)[1].split(" / ");
    for (const level of levels) assert.ok(skill.includes(`\`${level}\``), `技能里 scale 的档位缺 ${level}`);
    // 旧说法不许再有。
    for (const stale of ["输入是 4K 的要自己给", "不展开 `~`", "片长默认 60 秒", "规格封顶 1080p）"]) {
      assert.ok(!skill.includes(stale), `技能里还有旧说法「${stale}」`);
    }
    assert.doesNotMatch(skill, /`audio_probe`[^。\n]*不用用户点确认/, "audio_probe 要用户点确认（它不在免确认清单里），技能里别写它不用确认");
    // 路径可以写 ~/…、$TMPDIR/…；多写的参数会在回话最后提醒。
    for (const words of ["`~/", "`$TMPDIR/", "这个工具不认，没有生效"]) assert.ok(skill.includes(words), `技能里缺「${words}」`);
    // 1.7.6：工具数是 17（15 个处理工具 + media_status / media_cancel）；文件范围和 path-judge 的 storage 档一致。
    for (const words of ["17 个工具", "15 个处理工具", "media_status", "media_cancel", "整个存储", "受保护的目录仍拒绝"]) {
      assert.ok(skill.includes(words), `技能里缺「${words}」`);
    }
    // 「出问题怎么判断」的表里：封顶那两样不算问题、要转告；多写参数的提醒也有一行。
    const table = skill.slice(skill.indexOf("## 出问题时怎么判断"), skill.indexOf("## 做不到的"));
    assert.match(table, /\| `输入是 X×Y，已按 1080p 输出`[^\n]*\| \*\*不是问题\*\*[^\n]*转告用户/);
    assert.match(table, /\| `给的框是 W×H，超过 1080p 的上限[^\n]*\| \*\*不是问题\*\*/);
    assert.match(table, /\| `（参数 `xxx` 这个工具不认，没有生效）`/);
    // 技能里说的免确认名单和桥登记进 ZCode 配置的一致。
    // 那一句的名单在技能里跨了一行。
    const named = /不用确认的只有 ([^。]+?)。/.exec(skill);
    assert.ok(named, "技能里要有「不用确认的只有 …。」这一句");
    const inSkill = [...named[1].matchAll(/`([a-z_]+)`/g)].map((match) => match[1]).sort();
    const free = await startBridge({ name: "免确认名单" });
    const config = JSON.parse(readFileSync(zcodeConfigPath(free.home), "utf8"));
    const registered = config.permission.allowedTools.filter((name) => name.startsWith(`mcp__${MCP_SERVER_NAME}__`)).map((name) => name.slice(`mcp__${MCP_SERVER_NAME}__`.length)).sort();
    assert.deepEqual(inSkill, registered, "技能里「不用确认的只有」那几个，要和桥登记进免确认清单的一样");
    // 正文不超过 350 行（tools/test-builtin-skills.cjs 也钉着）。
    assert.ok(skill.split("\n").length <= 350, `技能太长了：${skill.split("\n").length} 行`);
  });

  await test("collectPaths：数组、mix 的两种写法、形状不对的值都逐个列出来，解析后能写回原处", () => {
    const args = { path: "a.mp3", paths: ["b.mp3", 7], mix: ["c.mp3", { path: "d.mp3", volume: 0.5 }, { volume: 2 }], out: "o.m4a", gainDb: 3 };
    const slots = collectPaths("audio_edit", args);
    assert.deepEqual(
      slots.map((slot) => `${slot.mode}:${slot.field}`),
      ["read:path", "read:paths[0]", "read:paths[1]", "read:mix[0]", "read:mix[1].path", "read:mix[2].path", "write:out"],
    );
    assert.equal(slots[2].value, 7, "数组里混进来的数字也要列出来（由桥去拒）");
    assert.equal(slots[5].value, undefined, "mix 里没有 path 的那一项也要列出来");
    for (const slot of slots) slot.put(`/${slot.value}`);
    assert.deepEqual(args, { path: "/a.mp3", paths: ["/b.mp3", "/7"], mix: ["/c.mp3", { path: "/d.mp3", volume: 0.5 }, { path: "/undefined", volume: 2 }], out: "/o.m4a", gainDb: 3 });
    assert.deepEqual(collectPaths("video_make", { frames: [] }), [], "空数组没有路径");
    assert.deepEqual(collectPaths("video_make", { frames: "a.jpg" }).map((slot) => [slot.field, slot.value]), [["frames", "a.jpg"]], "数组给成了字符串：整项列出来");
    assert.deepEqual(collectPaths("media_status", { jobId: "x" }), []);
    assert.deepEqual(collectPaths("没有这个工具", { path: "x" }), []);
    assert.equal(vttSideCar("/a/b.srt"), "/a/b.vtt");
    assert.equal(vttSideCar("/a/b.c.srt"), "/a/b.c.vtt");
    assert.equal(vttSideCar("/a/b"), "/a/b.vtt");
  });

  // ── 2. 桥拒绝 ────────────────────────────────────────────────────────────
  await test("桥拒绝：范围外的读（/data/local/tmp、别的 App 的目录）", async () => {
    says(await refused(mcp, media, "media_info", { path: "/data/local/tmp/x.mp4" }), "参数 path 的路径", "/data/local/tmp/x.mp4", "读不了", "范围之外", "设置 → 权限 → 文件访问范围");
    says(await refused(mcp, media, "video_probe", { path: "/data/data/com.other/files/a.mp4" }), "参数 path 的路径", "/data/data/com.other/files/a.mp4", "读不了", "范围之外");
  });

  await test("桥拒绝：范围外的写（App 目录之外、别的 App 的目录、/system 下）", async () => {
    says(await refused(mcp, media, "image_convert", { path: P.jpg, format: "png", out: join(outside, "x.png") }), "参数 out 的路径", "写不了", "范围之外");
    says(await refused(mcp, media, "image_edit", { path: P.jpg, out: "/data/data/com.other/files/x.jpg" }), "写不了", "范围之外");
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: "/system/x.mp4" }), "参数 out 的路径", "/system/x.mp4", "写不了", "只读的位置");
    says(await refused(mcp, media, "audio_mux", { video: P.clip, audio: "/data/local/tmp/a.m4a", out: W("o.mp4") }), "参数 audio 的路径", "读不了", "范围之外");
    says(await refused(mcp, media, "video_edit", { paths: [P.clip, "/data/local/tmp/b.mp4"] }), "参数 paths[1] 的路径", "/data/local/tmp/b.mp4");
    // 写到公共存储里 Download 以外的地方（ Movies）：这一档也不行。
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: "/storage/emulated/0/Movies/x.mp4" }), "写不了", "范围之外");
  });

  await test("桥拒绝：往受保护的目录里写（引擎目录、files/cli、护栏规则文件）", async () => {
    says(await refused(mcp, media, "image_convert", { path: P.jpg, format: "png", out: P.engineCode }), "参数 out 的路径", P.engineCode, "写不了", "受保护的目录");
    says(await refused(mcp, media, "image_convert", { path: P.jpg, format: "png", out: P.cliBin }), "写不了", "受保护的目录");
    says(await refused(mcp, media, "subtitle_build", { text: "你好", out: P.guardRules }), "参数 out 的路径", P.guardRules, "写不了", "受保护的目录");
    for (const target of [P.engineCode, P.cliBin, P.guardRules]) {
      assert.ok(A.lines.some((line) => line.startsWith("media bridge: refused ") && line.includes(target)), `引擎日志里要有这次拒绝（路径 ${target}）`);
    }
  });

  await test("桥拒绝：读秘密目录（偏好里的密钥、CLI 工具的凭据），尤其是 subtitle_build 的 textFile", async () => {
    says(await refused(mcp, media, "media_info", { path: P.prefs }), "读不了", "受保护的目录");
    says(await refused(mcp, media, "audio_probe", { path: P.creds }), "读不了", "受保护的目录");
    // 把密钥文件抄成一份 SRT 放进工作区：输入那一关就拦下。
    const leak = await refused(mcp, media, "subtitle_build", { textFile: P.prefs, out: W("抄出来的.srt") });
    says(leak, "参数 textFile 的路径", P.prefs, "读不了", "受保护的目录");
    says(await refused(mcp, media, "subtitle_build", { srtFile: P.creds, shiftMs: 500, out: W("x.srt") }), "参数 srtFile 的路径", "读不了");
    says(await refused(mcp, media, "subtitle_burn", { video: P.clip, srt: P.prefs, out: W("x.mp4") }), "参数 srt 的路径", "读不了");
    says(await refused(mcp, media, "video_make", { frames: [W("f1.png")], audio: P.creds, out: W("x.mp4") }), "参数 audio 的路径", "读不了");
    // 拒绝原因里只有路径，不带文件内容。
    assert.ok(!A.lines.join("\n").includes("TEST-ONLY-not-a-real"), "日志里不能带文件内容");
  });

  await test("桥拒绝：相对路径", async () => {
    says(await refused(mcp, media, "media_info", { path: "clip.mp4" }), "不是绝对路径");
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: "out.mp4" }), "参数 out 的路径", "不是绝对路径");
    says(await refused(mcp, media, "video_edit", { paths: [P.clip, "../b.mp4"] }), "参数 paths[1] 的路径", "不是绝对路径");
    // 「~」也不算：桥不替调用方展开。
    says(await refused(mcp, media, "media_info", { path: "~/clip.mp4" }), "不是绝对路径");
  });

  await test("桥拒绝：带 .. 的路径（判的和真正打开的可能不是同一个文件）", async () => {
    // 字面上消掉 .. 之后是「工作区 / libtv / credentials.json」，内核却是跟着链接进了 cli-home 再退一级：打开的是凭据文件。
    const tricky = `${W("creds")}/../libtv/credentials.json`;
    const reply = await refused(mcp, media, "audio_probe", { path: tricky });
    says(reply, "参数 path 的路径", "带着 . 或 ..");
    assert.ok(!reply.error.message.includes("受保护"), "应该在 .. 这一步就拒，不是碰巧被后面的判定拦下");
    // 直接拼字符串，不过 join：join 会把 .. 先消掉。
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: `${workspace}/a/../out.mp4` }), "参数 out 的路径", "a/../out.mp4", "带着 . 或 ..");
  });

  await test("桥拒绝：经过 /proc 的路径（字面上的，和经符号链接绕进去的）", async () => {
    says(await refused(mcp, media, "media_info", { path: "/proc/self/cwd/clip.mp4" }), "/proc/self/cwd/clip.mp4", "经过了 /proc");
    says(await refused(mcp, media, "media_info", { path: W("plink") }), "经过了 /proc");
  });

  await test("桥拒绝：符号链接指向范围外（工作区里建的，指向秘密目录和 App 目录之外）", async () => {
    says(await refused(mcp, media, "media_info", { path: W("leak.txt") }), W("leak.txt"), "读不了", "受保护的目录");
    says(await refused(mcp, media, "audio_probe", { path: W("creds", "credentials.json") }), "读不了", "受保护的目录");
    says(await refused(mcp, media, "subtitle_build", { textFile: W("leak.txt"), out: W("x.srt") }), "参数 textFile 的路径", "读不了", "受保护的目录");
    says(await refused(mcp, media, "image_edit", { path: P.jpg, out: W("creds", "new.json") }), "参数 out 的路径", "写不了", "受保护的目录");
    says(await refused(mcp, media, "media_info", { path: W("escape", "x.mp4") }), "读不了", "范围之外");
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: W("escape", "out.mp4") }), "写不了", "范围之外");
    // 帧目录里混一个这样的链接：逐个文件判，所以看得出来。
    says(await refused(mcp, media, "video_make", { frames: [W("f1.png"), W("leak.txt")], out: W("x.mp4") }), "参数 frames[1] 的路径", "读不了");
  });

  await test("桥拒绝：out 等于任何一个输入（直接写同一个路径，或者经符号链接指回它）", async () => {
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: P.clip }), "和输入是同一个文件");
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: W("same-clip.mp4") }), "和输入是同一个文件");
    says(await refused(mcp, media, "subtitle_burn", { video: P.clip, srt: W("a.srt"), out: W("a.srt") }), "和输入是同一个文件");
    says(await refused(mcp, media, "audio_mux", { video: P.clip, audio: W("a.m4a"), out: W("same-clip.mp4") }), "和输入是同一个文件");
    says(await refused(mcp, media, "video_edit", { paths: [P.clip, W("b.mp4")], out: W("b.mp4") }), "和输入是同一个文件");
  });

  await test("桥拒绝：subtitle_build 同时出 VTT 时多写的那个文件也判（撞上受保护目录、撞上 out）", async () => {
    // out 是 sub.srt（工作区里的新文件，没问题）；换成 .vtt 是 sub.vtt——一个指进 cli-home 的链接，写进去就是往受保护目录里写。
    says(await refused(mcp, media, "subtitle_build", { text: "你好", vtt: true, out: W("sub.srt") }), "out（换成 .vtt）", "sub.vtt", "写不了", "受保护的目录");
    says(await refused(mcp, media, "subtitle_build", { text: "你好", vtt: true, out: W("x.vtt") }), "out（换成 .vtt）", "和另一个要写的文件是同一个");
    // 多写的那个 .vtt 撞上输入的文字稿。
    says(await refused(mcp, media, "subtitle_build", { textFile: W("稿子.vtt"), vtt: true, out: W("稿子.srt") }), "out（换成 .vtt）", "和输入是同一个文件");
    // 正常的同时出 VTT 放行（见上面「桥放行」）。
  });

  await test("桥拒绝：表里没有的工具和参数、形状不对的值", async () => {
    says(await refused(mcp, media, "video_edit", { path: P.clip, output: W("o.mp4") }), "参数 output 不在登记过的参数里");
    says(await refused(mcp, media, "video_edit", { path: P.clip, out: W("o.mp4"), precise: true }), "参数 precise 不在登记过的参数里");
    says(await refused(mcp, media, "video_make", { framesDir: W("frames") }), "参数 framesDir 这里不收", "列成 frames");
    says(await refused(mcp, media, "video_make", { frames: "a.jpg" }), "参数 frames 的路径", "a.jpg");
    says(await refused(mcp, media, "audio_edit", { path: W("a.mp3"), mix: [{ volume: 2 }], out: W("o.m4a") }), "参数 mix[0].path 的路径", "不是一个路径");
    says(await refused(mcp, media, "media_info", { path: 42 }), "不是一个路径");
    says(await refused(mcp, media, "media_start", { path: P.clip }), "没有这个工具");
    says(await refused(mcp, undefined, "media_info", "不是对象"), "参数要是一个 JSON 对象");
    says(await refused(mcp, undefined, "media_info", [P.clip]), "参数要是一个 JSON 对象");
  });

  // ── 3. 桥放行 ────────────────────────────────────────────────────────────
  await test("桥拒绝：写文件的工具不给 out（产物写到哪得先让桥判过；路径本身有问题时先报路径的原因）", async () => {
    // 真缺这个参数。
    for (const [tool, args] of [
      ["image_convert", { path: P.jpg, format: "png" }],
      ["video_edit", { path: P.clip }],
      ["video_make", { frames: [W("f1.png")] }],
      ["audio_edit", { path: W("a.mp3") }],
      ["subtitle_build", { text: "你好" }],
      ["subtitle_burn", { video: P.clip, text: "片头" }],
    ]) {
      says(await refused(mcp, media, tool, args), "没有给 out");
    }
    // 给了但不是路径（空白、空串、null）：逐个路径那一关就拒了。
    for (const [tool, args] of [
      ["image_edit", { path: P.jpg, out: "   " }],
      ["image_edit", { path: P.jpg, out: "" }],
      ["audio_extract", { path: P.clip, out: null }],
    ]) {
      const reply = await refused(mcp, media, tool, args);
      says(reply, "参数 out 的路径");
      assert.ok(!reply.error.message.includes("没有给 out"), reply.error.message);
    }
    // 路径的原因优先：缺 out 不该把「越界」盖过去。
    says(await refused(mcp, media, "video_edit", { path: "/data/local/tmp/x.mp4" }), "读不了", "范围之外");
    // 不写文件的工具不受影响；audio_probe 的 waveformOut 是可选的。
    await forwarded(mcp, media, "video_probe", { path: P.clip });
    await forwarded(mcp, media, "audio_probe", { path: W("a.mp3") });
    await forwarded(mcp, media, "audio_probe", { path: W("a.mp3"), waveformOut: W("波形.png") });
  });
  await test("桥放行：工作区里的文件读写、新文件、多个路径参数；args 原样转给 :media，结果照回", async () => {
    let cmd = await forwarded(mcp, media, "media_info", { path: P.clip });
    assert.deepEqual(cmd.args, { path: P.clip });
    cmd = await forwarded(mcp, media, "video_edit", { path: P.clip, out: W("还没生成的.mp4"), startMs: 0, endMs: 1000 });
    assert.deepEqual(cmd.args, { path: P.clip, out: W("还没生成的.mp4"), startMs: 0, endMs: 1000 });
    cmd = await forwarded(mcp, media, "audio_mux", { video: P.clip, audio: W("a.m4a"), out: W("o.mp4") });
    assert.deepEqual([cmd.tool, cmd.args.video, cmd.args.audio, cmd.args.out], ["audio_mux", P.clip, W("a.m4a"), W("o.mp4")]);
    cmd = await forwarded(mcp, media, "video_make", { frames: [W("f1.png"), W("f2.png")], audio: W("a.m4a"), out: W("x.mp4") }, { jobId: "j-1" });
    assert.deepEqual(cmd.args.frames, [W("f1.png"), W("f2.png")]);
    cmd = await forwarded(mcp, media, "subtitle_build", { text: "你好", vtt: true, durationMs: 5000, out: W("x.srt") });
    assert.deepEqual(cmd.args, { text: "你好", vtt: true, durationMs: 5000, out: W("x.srt") });
    for (const tool of ["media_status", "media_cancel"]) {
      cmd = await forwarded(mcp, media, tool, { jobId: "j-1" }, { jobId: "j-1", done: true });
      assert.deepEqual(cmd.args, { jobId: "j-1" });
    }
  });

  await test("桥放行：Download 里的文件（两种写法）、系统目录的读、受保护但不是秘密的目录的读、指向工作区自己的链接", async () => {
    let cmd = await forwarded(mcp, media, "video_edit", { path: "/storage/emulated/0/Download/a.mp4", out: "/storage/emulated/0/Download/b.mp4" });
    assert.equal(cmd.args.out, "/storage/emulated/0/Download/b.mp4");
    await forwarded(mcp, media, "video_probe", { path: "/sdcard/Download/a.mp4" });
    await forwarded(mcp, media, "video_probe", { path: "/system/build.prop" });
    // 引擎目录只许读、不许写（引擎护栏的规矩一样）：读得到。
    await forwarded(mcp, media, "media_info", { path: P.engineCode });
    await forwarded(mcp, media, "media_info", { path: P.guardRules });
    await forwarded(mcp, media, "video_edit", { path: W("same-clip.mp4"), out: W("o.mp4") });
  });

  await test("桥照转进度；一段数据里连着来几条命令逐条处理", async () => {
    const first = command(mcp, "video_edit", { path: P.clip, out: W("1.mp4") });
    const second = command(mcp, "video_edit", { path: P.clip, out: W("2.mp4") });
    const [cmd1, cmd2] = await Promise.all([
      media.take("cmd", (message) => message.id === first.id),
      media.take("cmd", (message) => message.id === second.id),
    ]);
    media.send({ kind: "progress", id: cmd1.id, progress: { frame: 3, total: 10 } });
    media.send({ kind: "result", id: cmd2.id, ok: false, error: { code: "execution_error", message: "第二段打不开" } });
    media.send({ kind: "result", id: cmd1.id, ok: true, result: { out: "1.mp4" } });
    const progress = await mcp.take("progress", (message) => message.id === first.id);
    assert.deepEqual(progress.progress, { frame: 3, total: 10 });
    const [ok, failed] = await Promise.all([first, second]);
    assert.deepEqual([ok.ok, ok.result], [true, { out: "1.mp4" }]);
    assert.deepEqual([failed.ok, failed.error.code, failed.error.message], [false, "execution_error", "第二段打不开"]);
  });

  await test("要拒的命令不去把 :media 拉起来（:media 不在、界面连着）", async () => {
    media.close();
    await until(() => media.closed, 5000, "假的 :media 断开");
    ui = peer(A.server, "ui");
    assert.equal(await ui.ready(), true);
    const reply = await command(mcp, "media_info", { path: "/data/local/tmp/x.mp4" });
    assert.equal(reply.error.code, "denied", "该拒的还是拒，不是「媒体进程没在运行」");
    await delay(100);
    assert.equal(ui.of("start").length, 0, "界面不该收到 start");
    media = peer(A.server, "media");
    assert.equal(await media.ready(), true);
    // :media 回来之后，放行的命令直接发，不再请界面。
    await forwarded(mcp, media, "media_info", { path: P.clip });
    assert.equal(ui.of("start").length, 0);
  });

  await test("角色和令牌：界面、:media 发来的「命令」不认；令牌不对一律拒", async () => {
    mcp.messages.length = 0; // 前面哪一组没过的话，这里可能留着它晚到的结果；这一组只看自己发的那两条。
    const bad = peer(A.server, "media", "wrong-token");
    assert.equal(await bad.ready(), false, "令牌不对的要被拒");
    ui.send({ kind: "cmd", id: "from-ui", tool: "media_info", args: { path: P.clip } });
    media.send({ kind: "cmd", id: "from-media", tool: "media_info", args: { path: P.clip } });
    await delay(80);
    assert.equal(media.of("cmd").filter((message) => message.id !== "from-media").length, 0, "别的角色发的命令不转发");
    assert.equal(mcp.messages.length, 0);
  });

  // ── 「整个存储」档 ────────────────────────────────────────────────────────
  await test("「整个存储」档：范围外但不是受保护目录的读写可以；受保护的仍然不行", async () => {
    const B = await startBridge({ name: "storage", env: SCOPE_STORAGE });
    const bMedia = peer(B.server, "media");
    const bMcp = peer(B.server, "mcp");
    assert.equal(await bMedia.ready(), true);
    assert.equal(await bMcp.ready(), true);
    await forwarded(bMcp, bMedia, "video_edit", { path: "/data/local/tmp/a.mp4", out: "/data/local/tmp/b.mp4" });
    await forwarded(bMcp, bMedia, "media_info", { path: W("escape", "x.mp4") });
    await forwarded(bMcp, bMedia, "video_edit", { path: P.clip, out: join(outside, "o.mp4") });
    await forwarded(bMcp, bMedia, "video_edit", { path: P.clip, out: "/system/x.mp4" });
    // 只挡受保护目录：秘密目录都在受保护名单里，读写都不行。
    says(await refused(bMcp, bMedia, "image_convert", { path: P.jpg, format: "png", out: P.engineCode }), "写不了", "受保护的目录");
    says(await refused(bMcp, bMedia, "subtitle_build", { textFile: P.prefs, out: W("x.srt") }), "参数 textFile 的路径", "读不了", "受保护的目录");
    says(await refused(bMcp, bMedia, "audio_probe", { path: P.creds }), "读不了", "受保护的目录");
    says(await refused(bMcp, bMedia, "media_info", { path: W("leak.txt") }), "受保护的目录");
    // 和范围无关的那几条照旧。
    says(await refused(bMcp, bMedia, "media_info", { path: "clip.mp4" }), "不是绝对路径");
    says(await refused(bMcp, bMedia, "video_edit", { path: P.clip, out: P.clip }), "和输入是同一个文件");
    says(await refused(bMcp, bMedia, "media_info", { path: W("plink") }), "经过了 /proc");
    says(await refused(bMcp, bMedia, "video_edit", { path: P.clip, output: W("o.mp4") }), "不在登记过的参数里");
    await forwarded(bMcp, bMedia, "media_status", { jobId: "j-1" }, { done: false });
    bMedia.close();
    bMcp.close();
  });

  // ── 4. 判定函数拿不到 ────────────────────────────────────────────────────
  await test("判定函数拿不到：带路径的命令一律拒绝（哪怕这一条没带路径），media_status / media_cancel 照常，日志说明原因", async () => {
    const C = await startBridge({ name: "no-judge", dir: join(root, "没有护栏的引擎目录") });
    const cMedia = peer(C.server, "media");
    const cMcp = peer(C.server, "mcp");
    assert.equal(await cMedia.ready(), true);
    assert.equal(await cMcp.ready(), true);
    const line = C.lines.find((entry) => entry.includes("the path check is unavailable"));
    assert.ok(line, `日志里要说明判定函数拿不到：\n${C.lines.join("\n")}`);
    assert.ok(line.includes("commands that carry paths are refused"));
    for (const [tool, args] of [
      ["media_info", { path: P.clip }],
      ["video_edit", { path: "/data/local/tmp/a.mp4", out: P.engineCode }],
      ["video_make", {}],
      ["subtitle_build", { text: "你好" }],
    ]) {
      const reply = await command(cMcp, tool, args);
      assert.equal(reply.ok, false);
      assert.equal(reply.error.code, "denied");
      assert.ok(reply.error.message.includes("判定函数拿不到"), reply.error.message);
    }
    await delay(60);
    assert.equal(cMedia.of("cmd").length, 0, "一条都不能发给 :media");
    await forwarded(cMcp, cMedia, "media_status", { jobId: "j-1" }, { done: true });
    await forwarded(cMcp, cMedia, "media_cancel", { jobId: "j-1" }, { cancelled: true });
    cMedia.close();
    cMcp.close();
  });

  // ── 5. 超时、断开 ────────────────────────────────────────────────────────
  await test("时限：正式的加起来要在 ZCode 调工具的超时之内（15 + 600 + 30 < 660 秒）", () => {
    assert.equal(START_TIMEOUT_MS, 15_000);
    assert.ok(START_TIMEOUT_MS + 600_000 + 30_000 < MCP_SERVER_TIMEOUT_MS);
  });

  await test("超时：给 MCP 回超时的同时，给 :media 发 cancel", async () => {
    const D = await startBridge({ name: "timeouts", timeouts: SHORT_TIMEOUTS });
    const dMedia = peer(D.server, "media");
    const dMcp = peer(D.server, "mcp");
    assert.equal(await dMedia.ready(), true);
    assert.equal(await dMcp.ready(), true);
    const pending = command(dMcp, "video_edit", { path: P.clip, out: W("o.mp4"), timeoutMs: 1 });
    const same = (message) => message.id === pending.id;
    await dMedia.take("cmd", same);
    assert.deepEqual(await dMedia.take("cancel", same), { kind: "cancel", id: pending.id }, "cancel 要带着同一条命令的 id");
    const reply = await pending;
    assert.deepEqual([reply.ok, reply.error.code, reply.error.sideEffect], [false, "timeout", "uncertain"]);
    // 结果回来之后再过一会儿，也不该再补发 cancel。
    await delay(SHORT_TIMEOUTS.marginMs * 2);
    assert.equal(dMedia.of("cancel").length, 0);
    dMedia.close();
    dMcp.close();
  });

  await test("MCP 连接断了：等着的命令作废，已经发给 :media 的要 cancel；还没发的（在等它启动）直接丢", async () => {
    const D = await startBridge({ name: "disconnect", timeouts: SHORT_TIMEOUTS });
    const dMedia = peer(D.server, "media");
    const dUi = peer(D.server, "ui");
    assert.equal(await dMedia.ready(), true);
    assert.equal(await dUi.ready(), true);
    // ① 已经发给 :media 的。
    const gone = peer(D.server, "mcp");
    assert.equal(await gone.ready(), true);
    gone.send({ kind: "cmd", id: "sent-then-gone", tool: "video_edit", args: { path: P.clip, out: W("o.mp4") } });
    await dMedia.take("cmd", (message) => message.id === "sent-then-gone");
    gone.close();
    assert.deepEqual(await dMedia.take("cancel", (message) => message.id === "sent-then-gone"), { kind: "cancel", id: "sent-then-gone" });
    // ② 还没发的：:media 断开后，命令在等它启动；这时 MCP 断开，之后 :media 连上来也不该收到这条。
    dMedia.close();
    await until(() => dMedia.closed, 5000, ":media 断开");
    const waiting = peer(D.server, "mcp");
    assert.equal(await waiting.ready(), true);
    waiting.send({ kind: "cmd", id: "held-then-gone", tool: "video_edit", args: { path: P.clip, out: W("o.mp4") } });
    await dUi.take("start");
    waiting.close();
    const back = peer(D.server, "media");
    assert.equal(await back.ready(), true);
    await delay(150);
    assert.equal(back.of("cmd").length, 0, "作废的命令不该在 :media 回来之后补发");
    assert.equal(back.of("cancel").length, 0, "没发出去的不用取消");
    back.close();
    dUi.close();
  });

  // ── 6. 登记 ZCode 配置 ───────────────────────────────────────────────────
  await test("登记：配置读不出来（坏 JSON、顶层是数组）时不登记、文件一个字节不动，日志里有路径、原因和「原文件没有动」", async () => {
    // 空文件不在这里：里面没有数据，和文件不存在一样，照常登记（见下面「配置是个空文件」那一组）。
    for (const [name, content, reason] of [
      ["broken-json", '{"auth":{"token":"sk-media-secret"},"mcp":{"servers":{', "not valid JSON"],
      ["broken-array", '[{"token":"sk-media-secret-2"}]', "an array"],
    ]) {
      const broken = await startBridge({ name, configFile: content });
      const file = zcodeConfigPath(broken.home);
      const before = readFileSync(file);
      assert.ok(readFileSync(file).equals(before), `${name}：配置坏掉时不能写文件`);
      const line = broken.lines.find((entry) => entry.includes(file));
      assert.ok(line, `${name}：日志里要有文件路径：\n${broken.lines.join("\n")}`);
      assert.ok(line.includes(reason) && line.includes("left untouched"), `${name}：日志里要有原因和「原文件没有动」：${line}`);
      assert.ok(!broken.lines.join("\n").includes("sk-media-secret"), `${name}：日志里不能带文件内容`);
      assert.equal(existsSync(join(broken.home, ".zcode", "media-bridge.json")), true, "桥自己的状态文件照写（调试用的脚本要它）");
    }
  });

  await test("登记：正常时登记的内容对；免确认清单只有只读的那五个，上次加错的会被拿掉，别的条目原样保留", async () => {
    const stale = `mcp__${MCP_SERVER_NAME}__`;
    const before = {
      auth: { token: "keep-me" },
      mcp: { servers: { other: { command: "node", args: ["x"] } } },
      permission: { mode: "build", allowedTools: ["Read", "mcp__zcode_browser__browser_open", `${stale}audio_probe`, `${stale}video_frames`, `${stale}image_convert`, `${stale}media_info`] },
    };
    const G = await startBridge({ name: "ok", configFile: JSON.stringify(before, null, 2) });
    const config = JSON.parse(readFileSync(zcodeConfigPath(G.home), "utf8"));
    assert.deepEqual(config.mcp.servers[MCP_SERVER_NAME], {
      command: process.execPath,
      args: [join(engineDir, "media-mcp.mjs")],
      env: { ZCODE_MEDIA_BRIDGE_PORT: String(G.server.port), ZCODE_MEDIA_BRIDGE_TOKEN: G.server.token },
      enabled: true,
      timeoutMs: MCP_SERVER_TIMEOUT_MS,
    });
    assert.deepEqual(config.mcp.servers.other, before.mcp.servers.other, "别的服务器原样保留");
    assert.deepEqual(config.auth, before.auth, "用户的令牌不能被冲掉");
    assert.deepEqual(config.permission, {
      mode: "build",
      // 只读、便宜的五个。会写文件的不在：audio_probe（带 waveformOut 会写图）、video_frames（写联系表）上次被加进去过，这次要拿掉。
      allowedTools: ["Read", "mcp__zcode_browser__browser_open", ...["media_info", "video_probe", "video_verify", "media_status", "media_cancel"].map((tool) => `${stale}${tool}`)],
    });
    assert.equal(config.allowedTools, undefined, "清单不能写在顶层");
    assert.deepEqual(Object.keys(config).sort(), ["auth", "mcp", "permission"]);
    // 每一个工具要么在清单里（只读的），要么明确不在。
    for (const tool of Object.keys(MEDIA_PATHS)) {
      const listed = config.permission.allowedTools.includes(`${stale}${tool}`);
      assert.equal(listed, ["media_info", "video_probe", "video_verify", "media_status", "media_cancel"].includes(tool), `${tool} 免不免确认`);
    }
    assert.deepEqual(
      JSON.parse(readFileSync(join(G.home, ".zcode", "media-bridge.json"), "utf8")),
      { port: G.server.port, token: G.server.token },
      "桥自己的状态文件",
    );
    assert.equal(existsSync(zcodeConfigPath(join(root, "homes", "第一次启动"))), false);
  });

  await test("登记：配置文件还不存在（第一次启动）时新建", async () => {
    const F = await startBridge({ name: "第一次启动" });
    const config = JSON.parse(readFileSync(zcodeConfigPath(F.home), "utf8"));
    assert.ok(config.mcp.servers[MCP_SERVER_NAME].command === process.execPath);
  });

  await test("登记：配置是个空文件（0 字节，或者只有空白）——里面没有数据，和不存在一样，照常登记", async () => {
    // 以前四个登记模块都是这么办的（解析不出东西就当空配置）；新加的检查不许改变它：没有数据可丢，工具照常能用。
    for (const [name, content] of [["空文件", ""], ["只有空白", " \n\t\n"]]) {
      const empty = await startBridge({ name, configFile: content });
      const config = JSON.parse(readFileSync(zcodeConfigPath(empty.home), "utf8"));
      assert.ok(config.mcp.servers[MCP_SERVER_NAME].command === process.execPath, `${name}：要照常登记`);
      assert.equal(empty.lines.some((entry) => entry.startsWith("cannot read the ZCode config")), false, `${name}：不该说配置读不出来：\n${empty.lines.join("\n")}`);
    }
  });

  await test("登记：以前能登记的配置形状现在还能登记（permission 不是对象、allowedTools 不是数组、mcp 不是对象、mcp.servers 是空的）", async () => {
    // 用户定的规矩：新改的东西不许影响之前的功能。engine/zcode-config.mjs 只拦「登记时会当场出事」的那一种形状（下一组），
    // 别的形状以前怎么登记现在还怎么登记——allowlist.mjs 和登记模块自己的 `|| {}` 本来就容错。
    const stale = `mcp__${MCP_SERVER_NAME}__`;
    for (const [name, shape, keeps] of [
      ["permission 是字符串", { permission: "build" }, (config) => config.permission.allowedTools.includes(`${stale}media_info`)],
      ["permission 是 null", { permission: null }, (config) => config.permission.allowedTools.includes(`${stale}media_info`)],
      ["allowedTools 是字符串", { permission: { mode: "build", allowedTools: "Read" } }, (config) => config.permission.mode === "build" && config.permission.allowedTools.includes(`${stale}media_info`)],
      ["mcp 是字符串", { mcp: "不是一个对象" }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["mcp 是 null", { mcp: null }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["mcp 是数组", { mcp: [1, 2] }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["mcp.servers 是 null", { mcp: { servers: null } }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["mcp.servers 是 false", { mcp: { servers: false } }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["mcp.servers 是 0", { mcp: { servers: 0 } }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["mcp.servers 是空串", { mcp: { servers: "" } }, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
      ["没有 mcp、没有 permission", {}, (config) => config.mcp.servers[MCP_SERVER_NAME].command === process.execPath],
    ]) {
      const odd = await startBridge({ name: `形状-${name}`, configFile: JSON.stringify({ auth: { token: "keep-me" }, ...shape }, null, 2) });
      const config = JSON.parse(readFileSync(zcodeConfigPath(odd.home), "utf8"));
      assert.deepEqual(config.auth, { token: "keep-me" }, `${name}：用户的令牌不能被冲掉`);
      assert.ok(keeps(config), `${name}：要照常登记`);
      assert.equal(odd.lines.some((entry) => entry.startsWith("cannot read the ZCode config") || entry.startsWith("cannot register the media tools")), false, `${name}：不该说没登记：\n${odd.lines.join("\n")}`);
    }
  });

  await test("配置里 mcp.servers 不是一个对象：读的那一步就判它坏了——不登记、只记日志，桥照常起来，配置文件一个字节不动", async () => {
    // 结构不对的配置（engine/zcode-config.mjs 的结构检查）和读不懂的配置一个待遇：登记模块拿不到 config，无从写起。
    const content = JSON.stringify({ auth: { token: "keep-me" }, mcp: { servers: "不是一个对象" } }, null, 2);
    const odd = await startBridge({ name: "odd-servers", configFile: content });
    assert.equal(readFileSync(zcodeConfigPath(odd.home), "utf8"), content, "出错时配置文件不能动");
    const line = odd.lines.find((entry) => entry.startsWith("cannot read the ZCode config") && entry.includes("the media tools are not registered"));
    assert.ok(line, `日志里要说明没登记、原因是什么：\n${odd.lines.join("\n")}`);
    assert.ok(line.includes("mcp.servers is a string"), `原因要说是哪个字段不对：\n${line}`);
    assert.ok(!odd.lines.join("\n").includes("keep-me"), "日志里不能带配置内容");
    const someone = peer(odd.server, "mcp");
    assert.equal(await someone.ready(), true, "桥本身要照常起来");
    someone.close();
  });

  await test("登记这一步自己出了错（配置读得出来，但写不回去）：只记日志，桥照常起来，配置文件一个字节不动", async () => {
    // 这一步跑在 listen 的回调里：抛出去的错 main.mjs 那层 try 接不到，会把整个引擎进程带死。
    const content = JSON.stringify({ auth: { token: "keep-me" } }, null, 2);
    const stuck = await startBridge({
      name: "unwritable",
      configFile: content,
      // 让写回失败：临时文件的位置上是个目录。
      before: (home) => mkdirSync(`${zcodeConfigPath(home)}.tmp`),
    });
    assert.equal(readFileSync(zcodeConfigPath(stuck.home), "utf8"), content, "出错时配置文件不能动");
    const line = stuck.lines.find((entry) => entry.startsWith("cannot write the ZCode config"));
    assert.ok(line, `日志里要说明登记失败：\n${stuck.lines.join("\n")}`);
    assert.ok(line.includes("EISDIR"), `原因要带上出错的原因：\n${line}`);
    assert.ok(!stuck.lines.join("\n").includes("keep-me"), "日志里不能带配置内容");
    const someone = peer(stuck.server, "mcp");
    assert.equal(await someone.ready(), true, "桥本身要照常起来");
    someone.close();
  });

  // ── 7. 工具服务（MCP）这头 ───────────────────────────────────────────────
  /** 模型调一个工具，假的 :media 回一个结果：把桥那头实际收到的 args 和模型的应答都交回来。 */
  async function modelCall(params, result) {
    const pending = mcpProcess.request({ id: nextId++, method: "tools/call", params });
    // 工具服务给命令的 id 是 UUID；桥那头自己发的（前面几组留下的）是 t1、t2 这种，不会认错。
    const cmd = await media.take("cmd", (message) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(message.id));
    media.send({ kind: "result", id: cmd.id, ok: true, result: result ?? { out: cmd.args.out ?? "产物" } });
    return { cmd, reply: await pending };
  }
  const textOf = (reply) => reply.result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  /** 应答里正文的那一段（第一段文字）：后面即使跟着提醒，这一段照旧是完整的结果。 */
  const mainText = (reply) => reply.result.content.find((part) => part.type === "text").text;
  /** 应答最后面的那段「多写的参数」提醒；没有提醒返回 null。 */
  const noteOf = (reply) => {
    const texts = reply.result.content.filter((part) => part.type === "text");
    const last = texts.at(-1).text;
    return texts.length > 1 && last.startsWith("（参数 ") ? last : null;
  };
  const isUUID = (message) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(message.id);

  await test("MCP：相对路径按项目目录解析成绝对路径（单个的、数组里的、mix 里的对象），绝对路径原样", async () => {
    let { cmd } = await modelCall({ name: "video_probe", arguments: { path: "clip.mp4" } });
    assert.equal(cmd.args.path, P.clip);
    ({ cmd } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", out: "out/成片.mp4" } }));
    assert.deepEqual(cmd.args, { path: P.clip, out: W("out", "成片.mp4") });
    ({ cmd } = await modelCall({ name: "video_edit", arguments: { paths: ["clip.mp4", "../ws2/b.mp4"], out: P.clip.replace("clip.mp4", "o.mp4") } }));
    assert.deepEqual(cmd.args.paths, [P.clip, join(workspace, "..", "ws2", "b.mp4")]);
    ({ cmd } = await modelCall({ name: "audio_edit", arguments: { path: "a.mp3", mix: ["b.mp3", { path: "c.mp3", volume: 0.5 }], out: "o.m4a" } }));
    assert.deepEqual(cmd.args.mix, [W("b.mp3"), { path: W("c.mp3"), volume: 0.5 }]);
    ({ cmd } = await modelCall({ name: "subtitle_build", arguments: { textFile: "稿子/第一集.txt", out: W("指定.srt") } }));
    assert.deepEqual([cmd.args.textFile, cmd.args.out], [W("稿子", "第一集.txt"), W("指定.srt")]);
    ({ cmd } = await modelCall({ name: "audio_probe", arguments: { path: "/storage/emulated/0/Download/a.mp3", waveformOut: "波形.png" } }));
    assert.deepEqual([cmd.args.path, cmd.args.waveformOut], ["/storage/emulated/0/Download/a.mp3", W("波形.png")]);
    ({ cmd } = await modelCall({ name: "audio_mux", arguments: { video: "clip.mp4", audio: "a.m4a", out: "o.mp4" } }));
    assert.deepEqual([cmd.args.video, cmd.args.audio, cmd.args.out], [P.clip, W("a.m4a"), W("o.mp4")]);
  });

  await test("MCP：路径开头的 ~ 和 $TMPDIR 先展开成绝对路径（读的、写的、数组里的、framesDir、mix 里的都认），再过桥", async () => {
    const tmp = join(appDir, "cache", "tmp");
    for (const [dir, name] of [[join(tmp, "frames"), "001.jpg"], [join(tmp, "frames"), "002.png"], [join(home, "pics"), "a.png"]]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), name);
    }
    // 每一条都是真的过了桥才到假的 :media 这里的（桥拒了 modelCall 就等不到）。
    const seen = [];
    const check = (cmd, field, expected) => {
      assert.deepEqual(cmd.args[field], expected);
      for (const value of Array.isArray(expected) ? expected : [expected]) seen.push(typeof value === "string" ? value : value.path);
    };
    let { cmd } = await modelCall({ name: "media_info", arguments: { path: "~/照片/x.jpg" } });
    check(cmd, "path", join(home, "照片", "x.jpg"));
    ({ cmd } = await modelCall({ name: "video_make", arguments: { frames: ["$TMPDIR/frames/001.jpg", "${TMPDIR}/frames/002.png"] } }));
    check(cmd, "frames", [join(tmp, "frames", "001.jpg"), join(tmp, "frames", "002.png")]);
    ({ cmd } = await modelCall({ name: "video_make", arguments: { framesDir: "$TMPDIR/frames" } }));
    check(cmd, "frames", [join(tmp, "frames", "001.jpg"), join(tmp, "frames", "002.png")]);
    ({ cmd } = await modelCall({ name: "video_make", arguments: { framesDir: "~/pics" } }));
    check(cmd, "frames", [join(home, "pics", "a.png")]);
    ({ cmd } = await modelCall({ name: "video_edit", arguments: { paths: ["~/a.mp4", "$TMPDIR/b.mp4"] } }));
    check(cmd, "paths", [join(home, "a.mp4"), join(tmp, "b.mp4")]);
    ({ cmd } = await modelCall({ name: "subtitle_build", arguments: { textFile: "~/稿子.txt" } }));
    check(cmd, "textFile", join(home, "稿子.txt"));
    ({ cmd } = await modelCall({ name: "subtitle_build", arguments: { srtFile: "${TMPDIR}/旧字幕.srt" } }));
    check(cmd, "srtFile", join(tmp, "旧字幕.srt"));
    ({ cmd } = await modelCall({ name: "audio_edit", arguments: { path: "~/a.mp3", mix: [{ path: "$TMPDIR/b.mp3", volume: 0.5 }] } }));
    check(cmd, "path", join(home, "a.mp3"));
    check(cmd, "mix", [{ path: join(tmp, "b.mp3"), volume: 0.5 }]);
    ({ cmd } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", out: "~/成片.mp4" } }));
    check(cmd, "out", join(home, "成片.mp4"));
    ({ cmd } = await modelCall({ name: "audio_probe", arguments: { path: "a.mp3", waveformOut: "$TMPDIR/波形.png" } }));
    check(cmd, "waveformOut", join(tmp, "波形.png"));
    // 展开出来的是规范的绝对路径：TMPDIR 结尾带着斜杠（TMPDIR 常量故意这么给），也不会出现双斜杠——桥那头带 . 或者双斜杠的路径会被拒。
    for (const value of seen) assert.ok(isAbsolute(value) && value === normalize(value), `展开之后不是规范的绝对路径：${value}`);
  });

  await test("MCP：只展开开头的 ~ 和 $TMPDIR——不在开头的、别的变量、~用户名、小写的 tmpdir、后面不带斜杠的，都按原样当相对路径", async () => {
    for (const [value, expected] of [
      ["a/$TMPDIR/x.jpg", W("a", "$TMPDIR", "x.jpg")],
      ["a/~/x.jpg", W("a", "~", "x.jpg")],
      ["${TMPDIR}x/y.jpg", W("${TMPDIR}x", "y.jpg")],
      ["$HOME/x.jpg", W("$HOME", "x.jpg")],
      ["$tmpdir/x.jpg", W("$tmpdir", "x.jpg")],
      ["~someone/x.jpg", W("~someone", "x.jpg")],
      ["x~/y.jpg", W("x~", "y.jpg")],
      ["~", W("~")],
      ["$TMPDIR", W("$TMPDIR")],
      ["${TMPDIR}", W("${TMPDIR}")],
    ]) {
      const { cmd } = await modelCall({ name: "media_info", arguments: { path: value } });
      assert.equal(cmd.args.path, expected, value);
    }
    // 写的路径也只认开头。
    const { cmd } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", out: "x/$TMPDIR/y.mp4" } });
    assert.equal(cmd.args.out, W("x", "$TMPDIR", "y.mp4"));
  });

  await test("MCP：环境里没有 TMPDIR 时 $TMPDIR/ 不展开，照旧当相对路径往下走（列不了目录就如实说列不了）；~ 照常展开", async () => {
    const bare = startMcp(A.server, {}, { without: ["TMPDIR"] });
    const callOn = async (params) => {
      const pending = bare.request({ id: nextId++, method: "tools/call", params });
      const cmd = await media.take("cmd", isUUID);
      media.send({ kind: "result", id: cmd.id, ok: true, result: {} });
      await pending;
      return cmd;
    };
    let cmd = await callOn({ name: "video_make", arguments: { frames: ["$TMPDIR/frames/001.jpg"] } });
    assert.deepEqual(cmd.args.frames, [W("$TMPDIR", "frames", "001.jpg")], "没有 TMPDIR 就当相对路径，后面找不到文件时由 :media 如实报错");
    cmd = await callOn({ name: "video_edit", arguments: { path: "clip.mp4", out: "$TMPDIR/x.mp4" } });
    assert.equal(cmd.args.out, W("$TMPDIR", "x.mp4"));
    cmd = await callOn({ name: "media_info", arguments: { path: "~/x.jpg" } });
    assert.equal(cmd.args.path, join(home, "x.jpg"));
    const listed = await bare.request({ id: nextId++, method: "tools/call", params: { name: "video_make", arguments: { framesDir: "$TMPDIR/frames" } } });
    assert.equal(listed.result.isError, true);
    assert.match(textOf(listed), /列不了目录/);
    bare.child.kill();
  });

  await test("MCP：video_make 的 framesDir 在这里列成 frames[]（只收 jpg / png / webp，按文件名排序），桥那头收不到 framesDir", async () => {
    mkdirSync(W("frames"), { recursive: true });
    for (const name of ["b.jpg", "A.PNG", "c.txt", "d.webp", "e.jpeg", "f.gif"]) writeFileSync(W("frames", name), name);
    let { cmd } = await modelCall({ name: "video_make", arguments: { framesDir: "frames" } });
    assert.deepEqual(cmd.args.frames, [W("frames", "A.PNG"), W("frames", "b.jpg"), W("frames", "d.webp"), W("frames", "e.jpeg")]);
    assert.equal(Object.hasOwn(cmd.args, "framesDir"), false);
    ({ cmd } = await modelCall({ name: "video_make", arguments: { framesDir: W("frames") } }));
    assert.equal(cmd.args.frames.length, 4, "绝对路径的目录也行");
    ({ cmd } = await modelCall({ name: "video_make", arguments: { frames: [W("frames", "b.jpg")], framesDir: "" } }));
    assert.deepEqual(cmd.args, { frames: [W("frames", "b.jpg")], out: cmd.args.out }, "空的 framesDir 当没给");
  });

  await test("MCP：framesDir 列不出来（目录不在、里面没有图片、和 frames 一起给）时如实回话，不发给桥", async () => {
    for (const [arguments_, words] of [
      [{ framesDir: "没有这个目录" }, ["列不了目录", W("没有这个目录")]],
      [{ framesDir: "空的" }, ["没有能当帧的图片"]],
      [{ frames: [W("frames", "b.jpg")], framesDir: "frames" }, ["只给一个"]],
      [{ framesDir: 42 }, ["framesDir 要是一个目录的路径"]],
    ]) {
      mkdirSync(W("空的"), { recursive: true });
      const reply = await mcpProcess.request({ id: nextId++, method: "tools/call", params: { name: "video_make", arguments: arguments_ } });
      assert.equal(reply.result.isError, true, JSON.stringify(arguments_));
      for (const word of words) assert.ok(textOf(reply).includes(word), `「${word}」：${textOf(reply)}`);
    }
    await delay(80);
    assert.equal(media.of("cmd").length, 0, "这些都不该发给桥");
  });

  await test("MCP：不给 out 时放在项目目录的 .zcode/artifacts/media/ 下，名字取输入文件加时间戳，绝不等于输入", async () => {
    const cases = [
      ["image_convert", { path: "photo.jpg", format: "png" }, /^photo-\d{8}-\d{6}\.png$/],
      ["image_convert", { path: "photo.jpg", format: "heic" }, /^photo-\d{8}-\d{6}\.heic$/],
      ["image_edit", { path: "photo.jpg", rotate: 90 }, /^photo-\d{8}-\d{6}\.jpg$/],
      ["image_frames", { path: "动图.gif" }, /^动图-\d{8}-\d{6}\.jpg$/],
      ["video_frames", { path: "clip.mp4" }, /^clip-\d{8}-\d{6}\.jpg$/],
      ["video_make", { frames: [W("frames", "b.jpg")] }, /^video-\d{8}-\d{6}\.mp4$/],
      ["video_edit", { path: "clip.mp4", startMs: 0 }, /^clip-\d{8}-\d{6}\.mp4$/],
      ["video_edit", { paths: ["a.mp4", "b.mp4"] }, /^video-\d{8}-\d{6}\.mp4$/],
      ["subtitle_burn", { video: "clip.mp4", text: "片头" }, /^clip-\d{8}-\d{6}\.mp4$/],
      ["audio_mux", { video: "clip.mp4", audio: "a.m4a" }, /^clip-\d{8}-\d{6}\.mp4$/],
      ["audio_extract", { path: "clip.mp4" }, /^clip-\d{8}-\d{6}\.m4a$/],
      ["audio_edit", { path: "a.mp3" }, /^a-\d{8}-\d{6}\.m4a$/],
      ["audio_edit", { path: "a.mp3", format: "aac" }, /^a-\d{8}-\d{6}\.m4a$/],
      ["audio_edit", { path: "a.mp3", format: "opus" }, /^a-\d{8}-\d{6}\.m4a$/],
      ["audio_edit", { path: "a.mp3", format: "flac" }, /^a-\d{8}-\d{6}\.flac$/],
      ["audio_edit", { path: "a.mp3", format: "wav" }, /^a-\d{8}-\d{6}\.wav$/],
      ["audio_edit", { mix: ["b.mp3"] }, /^audio-\d{8}-\d{6}\.m4a$/],
      ["subtitle_build", { text: "你好" }, /^subtitle-\d{8}-\d{6}\.srt$/],
      ["subtitle_build", { textFile: "稿子.txt" }, /^稿子-\d{8}-\d{6}\.srt$/],
    ];
    const artifacts = join(workspace, ".zcode", "artifacts", "media");
    for (const [name, arguments_, pattern] of cases) {
      const { cmd } = await modelCall({ name, arguments: arguments_ });
      assert.ok(cmd.args.out.startsWith(`${artifacts}/`), `${name}：默认的 out 要在 ${artifacts} 下，实际是 ${cmd.args.out}`);
      assert.match(cmd.args.out.slice(artifacts.length + 1), pattern, `${name}：默认的 out 的名字`);
      // 绝不默认成输入文件本身或者它的同名文件。
      for (const value of Object.values(cmd.args)) for (const input of Array.isArray(value) ? value : [value]) {
        if (typeof input === "string" && input !== cmd.args.out) assert.notEqual(cmd.args.out, input, `${name}：out 不能等于输入 ${input}`);
      }
      assert.equal(existsSync(cmd.args.out), false, "这里只算路径，不建文件（文件由 :media 写）");
    }
    // 给了 out（相对的、绝对的）就不补默认。
    let { cmd } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", out: "out/x.mp4" } });
    assert.equal(cmd.args.out, W("out", "x.mp4"));
    ({ cmd } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", out: "   " } }));
    assert.match(cmd.args.out, /\.zcode\/artifacts\/media\/clip-\d{8}-\d{6}\.mp4$/, "只有空白的 out 当没给");
    // audio_probe 的 waveformOut 是可选的：不给就没有，不补默认。
    ({ cmd } = await modelCall({ name: "audio_probe", arguments: { path: "a.mp3" } }));
    assert.deepEqual(cmd.args, { path: W("a.mp3") });
    ({ cmd } = await modelCall({ name: "media_info", arguments: { path: "a.jpg" } }));
    assert.deepEqual(cmd.args, { path: W("a.jpg") }, "不写文件的工具没有 out");
  });

  await test("MCP：同一秒里默认的 out 已经有了就不覆盖，往后编号", async () => {
    // 让「已经有了」成立：先按现在的秒数算出一个路径，把它建出来，再调用。
    const now = new Date();
    const two = (value) => String(value).padStart(2, "0");
    const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
    const dir = join(workspace, ".zcode", "artifacts", "media");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `photo-${stamp}.png`), "上一次的");
    writeFileSync(join(dir, `photo-${stamp}-2.png`), "上一次的");
    const { cmd } = await modelCall({ name: "image_convert", arguments: { path: "photo.jpg", format: "png" } });
    const name = cmd.args.out.slice(dir.length + 1);
    const expected = new RegExp(`^photo-\\d{8}-\\d{6}(-[2-9])?\\.png$`);
    assert.match(name, expected);
    assert.ok(!["", "-2"].some((suffix) => name === `photo-${stamp}${suffix}.png`), `不能覆盖已经有了的：${name}`);
  });

  await test("MCP：结果里带 preview 时应答里有图片内容（排在文字前面）；不带就没有", async () => {
    const preview = join(appDir, "cache", "preview.jpg");
    writeFileSync(preview, TINY_JPEG);
    let { reply } = await modelCall({ name: "video_frames", arguments: { path: "clip.mp4" } }, { out: W("x.jpg"), preview, times: [0, 1000], columns: 2 });
    assert.deepEqual(reply.result.content[0], { type: "image", data: TINY_JPEG.toString("base64"), mimeType: "image/jpeg" });
    assert.equal(reply.result.content[1].type, "text");
    assert.deepEqual(JSON.parse(reply.result.content[1].text), { out: W("x.jpg"), preview, times: [0, 1000], columns: 2 });
    assert.equal(reply.result.isError, false);
    ({ reply } = await modelCall({ name: "video_frames", arguments: { path: "clip.mp4" } }, { out: W("y.jpg"), times: [0] }));
    assert.deepEqual(reply.result.content.map((part) => part.type), ["text"], "没有 preview 就只回文字");
    ({ reply } = await modelCall({ name: "media_info", arguments: { path: "clip.mp4" } }, { preview: "不是绝对路径.jpg" }));
    assert.deepEqual(reply.result.content.map((part) => part.type), ["text"], "preview 不是绝对路径就不发");
  });

  await test("MCP：preview 太大（超过 1MB）或者读不到时不发图、记一行日志，文字照回", async () => {
    const big = join(appDir, "cache", "big.jpg");
    writeFileSync(big, Buffer.concat([TINY_JPEG, Buffer.alloc(1024 * 1024, 1)]));
    let { reply } = await modelCall({ name: "video_frames", arguments: { path: "clip.mp4" } }, { out: W("x.jpg"), preview: big });
    assert.deepEqual(reply.result.content.map((part) => part.type), ["text"]);
    assert.equal(reply.result.isError, false);
    assert.ok(mcpProcess.errors.join("").includes("the preview is not sent (超过"), mcpProcess.errors.join(""));
    ({ reply } = await modelCall({ name: "video_frames", arguments: { path: "clip.mp4" } }, { out: W("x.jpg"), preview: join(appDir, "cache", "不在.jpg") }));
    assert.deepEqual(reply.result.content.map((part) => part.type), ["text"]);
    assert.ok(mcpProcess.errors.join("").includes("the preview is not sent (ENOENT"), mcpProcess.errors.join(""));
  });

  await test("MCP：被桥拒绝时如实回话（带着护栏的原因，isError）", async () => {
    const reply = await mcpProcess.request({ id: nextId++, method: "tools/call", params: { name: "subtitle_build", arguments: { textFile: P.prefs } } });
    assert.equal(reply.result.isError, true);
    assert.ok(textOf(reply).includes("【文件护栏】"), textOf(reply));
    assert.ok(textOf(reply).includes("subtitle_build 没有执行"), textOf(reply));
    assert.ok(textOf(reply).includes("参数 textFile 的路径"), textOf(reply));
    assert.ok(textOf(reply).includes("设置 → 权限 → 文件访问范围") === false, "受保护的目录和范围无关，不该叫用户去调范围");
  });

  await test("MCP：模型多写的参数不带去桥；后台任务回 jobId 和查法", async () => {
    let { cmd, reply } = await modelCall({ name: "video_probe", arguments: { path: "clip.mp4", quality: 90, precise: true } }, { durationMs: 1000 });
    assert.deepEqual(cmd.args, { path: P.clip });
    // 正文那一段照旧是结果的 JSON（提醒另起一段放在后面，不混进 JSON）。
    assert.deepEqual(JSON.parse(mainText(reply)), { durationMs: 1000 });
    assert.equal(noteOf(reply), "（参数 `quality`、`precise` 这个工具不认，没有生效）");
    ({ cmd, reply } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", background: true } }, { jobId: "media-abc", started: true }));
    assert.equal(cmd.args.background, true);
    assert.match(textOf(reply), /任务已开始（jobId media-abc）/);
    assert.match(textOf(reply), /media_status/);
    assert.equal(noteOf(reply), null, "没有多写的参数就没有提醒");
    ({ cmd } = await modelCall({ name: "media_status", arguments: { jobId: "media-abc" } }, { jobId: "media-abc", done: false, progress: { stage: "转码" } }));
    assert.deepEqual(cmd.args, { jobId: "media-abc" });
    const unknown = await mcpProcess.request({ id: nextId++, method: "tools/call", params: { name: "media_start", arguments: {} } });
    assert.equal(unknown.error.code, -32602);
  });

  await test("MCP：模型多写的参数不悄悄丢——应答的最后一段列出来：几个列几个，小图还在最前面，正文那段照样能当 JSON 读", async () => {
    const preview = join(appDir, "cache", "preview.jpg");
    writeFileSync(preview, TINY_JPEG);
    let { cmd, reply } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", precise: true } }, { out: "x.mp4", fits: true });
    assert.equal(Object.hasOwn(cmd.args, "precise"), false, "多写的不带给桥");
    assert.deepEqual(reply.result.content.map((part) => part.type), ["text", "text"]);
    assert.deepEqual(JSON.parse(reply.result.content[0].text), { out: "x.mp4", fits: true });
    assert.equal(reply.result.content[1].text, "（参数 `precise` 这个工具不认，没有生效）");
    assert.equal(reply.result.isError, false, "只是提醒，不算出错");
    // 几个就列几个，按模型给的顺序。
    ({ reply } = await modelCall({ name: "video_probe", arguments: { path: "clip.mp4", speed: 2, quality: 90, precise: true } }, { durationMs: 1 }));
    assert.equal(noteOf(reply), "（参数 `speed`、`quality`、`precise` 这个工具不认，没有生效）");
    // 小图在最前面，提醒在最后。
    ({ reply } = await modelCall({ name: "video_frames", arguments: { path: "clip.mp4", sheet: false } }, { out: "x.jpg", preview, times: [0] }));
    assert.deepEqual(reply.result.content.map((part) => part.type), ["image", "text", "text"]);
    assert.deepEqual(reply.result.content[0], { type: "image", data: TINY_JPEG.toString("base64"), mimeType: "image/jpeg" });
    assert.equal(reply.result.content.at(-1).text, "（参数 `sheet` 这个工具不认，没有生效）");
    // 后台任务：「任务已开始」那一条后面也附。
    ({ cmd, reply } = await modelCall({ name: "video_edit", arguments: { path: "clip.mp4", background: true, precise: true } }, { jobId: "media-xyz", started: true }));
    assert.equal(Object.hasOwn(cmd.args, "precise"), false);
    assert.match(reply.result.content[0].text, /^任务已开始（jobId media-xyz）/);
    assert.equal(reply.result.content.at(-1).text, "（参数 `precise` 这个工具不认，没有生效）");
    // 查进度、取消这种不带路径的也提醒。
    ({ reply } = await modelCall({ name: "media_cancel", arguments: { jobId: "media-xyz", force: true } }, { jobId: "media-xyz", cancelled: true }));
    assert.equal(noteOf(reply), "（参数 `force` 这个工具不认，没有生效）");
  });

  await test("MCP：出错的应答里也提醒多写的参数（桥拒的、:media 报错的、参数整理不了的）——重试的时候更要知道哪个没生效", async () => {
    // 桥拒的。
    const denied = await mcpProcess.request({ id: nextId++, method: "tools/call", params: { name: "subtitle_build", arguments: { textFile: P.prefs, shift: 5 } } });
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0].text, /【文件护栏】/);
    assert.equal(denied.result.content.at(-1).text, "（参数 `shift` 这个工具不认，没有生效）");
    // :media 报错的。
    const pending = mcpProcess.request({ id: nextId++, method: "tools/call", params: { name: "video_edit", arguments: { path: "clip.mp4", precise: true } } });
    const cmd = await media.take("cmd", isUUID);
    media.send({ kind: "result", id: cmd.id, ok: false, error: { code: "execution_error", message: "第二段打不开" } });
    const failed = await pending;
    assert.equal(failed.result.isError, true);
    assert.match(failed.result.content[0].text, /第二段打不开/);
    assert.equal(failed.result.content.at(-1).text, "（参数 `precise` 这个工具不认，没有生效）");
    // 参数整理不了、没发给桥的。
    const bad = await mcpProcess.request({ id: nextId++, method: "tools/call", params: { name: "video_make", arguments: { framesDir: "没有这个目录", precise: true } } });
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /列不了目录/);
    assert.equal(bad.result.content.at(-1).text, "（参数 `precise` 这个工具不认，没有生效）");
  });

  await test("MCP：多写的参数名是模型给的字符串——反引号、换行去掉，太长的截短，不把一段乱东西原样抄进应答", async () => {
    const weird = "a`b\nc" + "d".repeat(100);
    const { reply } = await modelCall({ name: "video_probe", arguments: { path: "clip.mp4", [weird]: 1 } }, { durationMs: 1 });
    assert.equal(noteOf(reply), `（参数 \`abc${"d".repeat(61)}\` 这个工具不认，没有生效）`);
  });

  await test("MCP（带着 Node 文件护栏起的，和真机一样）：列不了范围外的帧目录时如实回话；App 缓存目录里的 preview 照样发得出来", async () => {
    for (const name of ["a.jpg", "b.jpg"]) writeFileSync(join(outside, "frames", name), name);
    // 照真机的样子摆：引擎脚本在 App 目录里（files/engine）。护栏一装上，连主脚本都要先过它——
    // 直接跑工程里的那一份会被拦（它在 App 目录之外），这本身就说明护栏在这个进程里是活的。
    const deviceEngine = join(appDir, "files", "engine");
    for (const name of ["media-mcp.mjs", "media-paths.mjs", "file-guard.cjs", "hardline.cjs"]) copyFileSync(join(engineDir, name), join(deviceEngine, name));
    const guardedErrors = [];
    const guarded = spawn(process.execPath, [join(deviceEngine, "media-mcp.mjs")], {
      cwd: workspace,
      env: {
        ...process.env,
        NODE_OPTIONS: `--require ${join(deviceEngine, "file-guard.cjs")}`,
        ZCODE_P26_APP_DIR: appDir,
        ZCODE_P26_FILE_SCOPE: "downloads",
        ZCODE_ENGINE_DIR: deviceEngine,
        HOME: home,
        ZCODE_MEDIA_BRIDGE_PORT: String(A.server.port),
        ZCODE_MEDIA_BRIDGE_TOKEN: A.server.token,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(guarded);
    guarded.stderr.on("data", (chunk) => guardedErrors.push(String(chunk)));
    let out = "";
    const replies = [];
    guarded.stdout.on("data", (chunk) => {
      out += chunk;
      let newline;
      while ((newline = out.indexOf("\n")) !== -1) {
        const line = out.slice(0, newline).trim();
        out = out.slice(newline + 1);
        if (line !== "") replies.push(JSON.parse(line));
      }
    });
    const request = (message) => new Promise((done, reject) => {
      guarded.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      const deadline = setTimeout(() => reject(new Error(`带护栏的工具服务没有回 ${message.method}`)), 8000);
      const tick = () => {
        const index = replies.findIndex((reply) => reply.id === message.id);
        if (index === -1) return setTimeout(tick, 20);
        clearTimeout(deadline);
        done(replies.splice(index, 1)[0]);
      };
      tick();
    });
    await until(() => guardedErrors.join("").includes("file-guard: installed"), 5000, `护栏装进工具服务进程（它的标准错误：${JSON.stringify(guardedErrors.join(""))}）`);
    const denied = await request({ id: 1, method: "tools/call", params: { name: "video_make", arguments: { framesDir: join(outside, "frames") } } });
    assert.equal(denied.result.isError, true);
    const body = denied.result.content[0].text;
    assert.ok(body.includes("列不了目录"), body);
    assert.ok(body.includes("denied by the file access scope"), body);
    await delay(80);
    assert.equal(media.of("cmd").length, 0, "范围外的帧一张都不该到桥");
    // 工作区里的帧目录列得了；缓存目录里的小图读得到。
    const preview = join(appDir, "cache", "preview.jpg");
    const pending = request({ id: 2, method: "tools/call", params: { name: "video_frames", arguments: { path: "clip.mp4" } } });
    const cmd = await media.take("cmd", (message) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(message.id));
    media.send({ kind: "result", id: cmd.id, ok: true, result: { out: W("x.jpg"), preview } });
    const reply = await pending;
    assert.deepEqual(reply.result.content[0], { type: "image", data: TINY_JPEG.toString("base64"), mimeType: "image/jpeg" });
    const made = request({ id: 3, method: "tools/call", params: { name: "video_make", arguments: { framesDir: "frames" } } });
    const madeCmd = await media.take("cmd", (message) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(message.id));
    assert.deepEqual(madeCmd.args.frames, [W("frames", "A.PNG"), W("frames", "b.jpg"), W("frames", "d.webp"), W("frames", "e.jpeg")]);
    media.send({ kind: "result", id: madeCmd.id, ok: true, result: { out: madeCmd.args.out } });
    assert.equal((await made).result.isError, false);
    guarded.kill();
  });

  // ── 8. 打包脚本 ──────────────────────────────────────────────────────────
  await test("打包脚本：手写清单和拷贝段都有 media-paths.mjs；桥和工具服务 import 的本地文件都在拷贝清单里", () => {
    const script = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
    assert.match(script, /^\/\/\s+media-paths\.mjs\s/m, "顶部的手写清单要有它");
    assert.match(script, /^ {2}await cp\(join\(engineDir, "media-paths\.mjs"\), join\(stageDir, "media-paths\.mjs"\)/m, "拷贝段要有它");
    const staged = new Set([...script.matchAll(/await cp\(join\(engineDir, "([^"]+)"\), join\(stageDir, /g)].map((match) => match[1]));
    // 整目录递归拷贝的行也算：目录里的文件（1.6.9 起 main.mjs import 的 i18n/index.mjs 就是）由它带上。
    // 只认后面明写 { recursive: true } 的那些，别的目录行不算数。
    const stagedDirs = [...script.matchAll(/await cp\(join\(engineDir, "([^"]+)"\), join\(stageDir, "[^"]+"\), \{ recursive: true \}\)/g)].map((match) => match[1]);
    const covered = (target) => staged.has(target) || stagedDirs.some((dir) => target.startsWith(`${dir}/`));
    for (const file of ["main.mjs", "media-bridge.mjs", "media-mcp.mjs"]) {
      for (const [, target] of readFileSync(join(engineDir, file), "utf8").matchAll(/from "\.\/([^"]+)"/g)) {
        assert.ok(existsSync(join(engineDir, target)), `${file} import 的 ${target} 不存在`);
        assert.ok(covered(target), `${file} import 的 ${target} 没在 build-engine.mjs 的拷贝清单里`);
      }
    }
    assert.equal(existsSync(join(engineDir, "media-paths.mjs")), true);
  });
} finally {
  for (const child of children) child.kill();
  for (const socket of peers) socket.destroy();
  for (const server of bridges) server.close();
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${failures.length === 0 ? `ok：${passed} 组全部通过` : `${failures.length} 组没过（共 ${passed} 组）`}`);
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
