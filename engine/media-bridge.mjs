// 媒体处理的桥（1.6.6）。和 Python 那条桥同一个写法，只是对端换成了 App 的 :media 进程。
//
//   media-mcp.mjs（stdio 的 MCP 服务，15 个工具）
//        → 本模块监听的回环 socket（每条命令先过文件护栏，再转发）
//        → 界面进程里绑着的 :media 服务（MediaHost 连上来，role = "media"）
//
// 为什么要有 :media 进程：媒体能力全在安卓平台 API 上（Media3、MediaCodec、Bitmap），引擎是 Node 调不到；
// 又不能放在界面进程里——合成一条 60 秒的片子要占图形处理器和内存，会和滑动、打字抢资源。
//
// 消息一行一个 JSON：
//   media 进程连上： {"kind":"hello","role":"media","token":"…"} → {"kind":"welcome"}
//   MCP 连上：       {"kind":"hello","role":"mcp","token":"…"}    → {"kind":"welcome"}
//   界面连上：       {"kind":"hello","role":"ui","token":"…"}     → {"kind":"welcome"}
//   MCP → media：    {"kind":"cmd","id":"…","tool":"media_info","args":{…}}   args 里的路径都必须是绝对路径
//   media → MCP：    {"kind":"result","id":"…","ok":true,"result":{…}}
//   桥 → media：     {"kind":"cancel","id":"…"}   等不到结果了（超时，或者发起它的 MCP 连接断了）：
//                                                        请它按 id 停下、删掉半截产物（不然它还在跑、还占着「只跑一个重活」的锁）
//   桥 → 界面：      {"kind":"start"}   请界面把 :media 服务拉起来
//   media → 桥：     {"kind":"progress","id":"…","progress":{…}}   任务的进度（转发给 MCP，见 media-mcp.mjs）
//
// media 不在怎么办（和 Python 一样：用到时才拉）：桥经界面连接发 start，命令先记着最多等 START_TIMEOUT_MS。
//
// 文件护栏（红线，2026-12-13 复核的 D1）：:media 进程不受任何护栏约束，而 path / out 这些路径都是模型给的——不拦的话，
// 模型能往引擎目录、files/cli、配置目录里写文件，也能把密钥文件抄成一份 SRT 再读出来。需求写明「新工具读写文件仍走现有护栏」。
// 这条桥是 :media 唯一的入口，所以判在这里：
//   - 借引擎原有的判定函数（file-guard.cjs 的 create()；做法同 terminal-gateway.mjs 的 makeLineJudge、go-wasi.mjs 的 openable），
//     规则和模型那边一字不差，这里一个字不抄；
//   - 哪些参数是路径见 media-paths.mjs；表里没有的工具、参数不转发（判不了的不能放过去）；
//   - 读的按「读」判、写的按「写」判，都按真实路径（符号链接解析掉）；写的不许等于任何一个读的（不覆盖用户的原片）；
//     写文件的工具必须给出 out（产物写到哪儿要先在这里判过），只认展开过的绝对路径、不认经过 /proc 的；
//   - 判定函数拿不到就一律不转发带路径的命令，不悄悄退成「什么都不查」。
// 为什么不放在 MCP 里：桥的端口和令牌写在 ~/.zcode/media-bridge.json，模型读得到、可以自己连上发命令。放在桥里，命令从哪来都要过这一道。
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { allowTools, disallowTools } from "./allowlist.mjs";
import { MEDIA_PATHS, acceptsField, collectPaths, expandsTo, takesPaths, vttSideCar } from "./media-paths.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "./zcode-config.mjs";

const require = createRequire(import.meta.url);

const HOST = "127.0.0.1";
export const MCP_SERVER_NAME = "zcode_media";
/** 给模型的 15 个处理工具（名字和 tools 里的一致）。查进度、取消（media_status、media_cancel）不碰文件，不在这个名单里。 */
export const MEDIA_TOOLS = [
  "media_info",
  "image_convert",
  "image_edit",
  "image_frames",
  "video_probe",
  "video_frames",
  "video_make",
  "video_edit",
  "video_verify",
  "audio_probe",
  "audio_extract",
  "audio_mux",
  "audio_edit",
  "subtitle_build",
  "subtitle_burn",
];
/** 进免确认清单的：只读、便宜。会写文件的一律要用户点确认——image_*、video_frames、video_make、video_edit、audio_*、subtitle_*。
 *  audio_probe 带 waveformOut 会写一张图，按最保守的算：它也不进。 */
const APPROVAL_FREE_TOOLS = ["media_info", "video_probe", "video_verify", "media_status", "media_cancel"];
/** 单次调用等多久：抽帧、探测这种短的几十秒；合成、转码由 media_start 立刻返回任务号，不等结果。 */
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const TIMEOUT_MARGIN_MS = 30_000;
const DEFAULT_TIMEOUTS = { defaultMs: DEFAULT_TIMEOUT_MS, maxMs: MAX_TIMEOUT_MS, marginMs: TIMEOUT_MARGIN_MS };
/** 请界面拉起 :media 之后最多等多久（进程起来、连上桥，一般一两秒）。 */
export const START_TIMEOUT_MS = 15_000;
/** ZCode 调 MCP 工具默认 30 秒就放弃：盖过最长的一次（600 秒 + 余量）。 */
export const MCP_SERVER_TIMEOUT_MS = 660_000;

/** 追符号链接最多追多少层（Linux 自己的上限是 40）。超过就当「看不明白了」。 */
const MAX_LINK_HOPS = 40;

const OUT_OF_SCOPE = "它在允许读写的范围之外";
const PROTECTED = "它是受保护的目录";
const READ_ONLY = "它是只读的位置（系统目录只许读）";
const SCOPE_HINT = "能读写的是工作区和 Download 文件夹；范围在「设置 → 权限 → 文件访问范围」里调。";

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

// 桥自己的状态文件（不是 ZCode 的配置）：调试用的脚本从 HOME 下读端口和令牌。
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

/**
 * 这条路径有没有经过 /proc：字面上以 /proc 开头，或者中间某一级符号链接指到 /proc 下面。
 *
 * /proc/self/… 这类链接在引擎进程里和在 :media 进程里指向的不是同一处（两个进程的当前目录、打开的文件各是各的）：
 * 桥在这里解析出来判过了，那边照原样打开的却可能是另一个文件——工作区里一个指向 /proc/self/cwd/… 的链接就能绕过判定。
 * 媒体文件不会放在 /proc 里，所以经过它的一律不认。
 */
function viaProc(absolute) {
  // 已经走过的各级：都不是链接，或者链接已经解开了。
  let walked = [];
  let pending = absolute.split("/").filter(Boolean);
  for (let hops = 0; pending.length > 0; ) {
    const name = pending.shift();
    if (name === ".") continue;
    if (name === "..") {
      walked.pop();
      continue;
    }
    walked.push(name);
    if (walked[0] === "proc") return true;
    const prefix = `/${walked.join("/")}`;
    let info;
    try {
      info = lstatSync(prefix);
    } catch {
      return false; // 这一级不存在（或者看不到）：它下面不会再有链接
    }
    if (!info.isSymbolicLink()) continue;
    if (++hops > MAX_LINK_HOPS) return true;
    let target;
    try {
      target = readlinkSync(prefix);
    } catch {
      return true; // 是链接却读不到它指向哪：看不明白了，不放
    }
    // 这一级换成它的目标：绝对目标从头走，相对目标接在它所在的目录后面。
    if (target.startsWith("/")) walked = [];
    else walked.pop();
    pending = [...target.split("/").filter(Boolean), ...pending];
  }
  return false;
}

/** check() 已经拒了，这里只挑一句话说清为什么（放不放是 check() 定的，这里不动它的结论）。 */
function reasonFor(rules, real, writing) {
  if (rules.isProtected(real)) return PROTECTED;
  if (writing && rules.classify(real) !== "none") return READ_ONLY;
  return OUT_OF_SCOPE;
}

const codeOf = (error) => (error && error.code ? error.code : error && error.message ? error.message : String(error));

/**
 * 判一个路径。允许返回 null；否则返回拒绝的原因（大白话，给调用方看的）。
 * [inputs] / [outputs] 是这条命令里已经判过的读、写的真实路径，用来挡「out 和输入是同一个文件」。
 */
function judgeOne(rules, scope, slot, inputs, outputs) {
  const writing = slot.mode === "write";
  const where = `参数 ${slot.field} 的路径`;
  if (typeof slot.value !== "string" || slot.value === "") return `${where}不是一个路径（要是非空的字符串）`;
  const value = slot.value;
  if (!isAbsolute(value)) return `${where}「${value}」不是绝对路径（相对路径要先按项目目录解析成绝对路径）`;
  // 只认已经展开的绝对路径。带 .. 的在这里判的和在那边打开的可能不是同一个文件：判定函数先把 .. 按字面消掉再解析，
  // 内核却是先跟着链接走、再退一级——「指向秘密目录里面某一级的链接 /.. /密钥」字面上看在工作区里，打开的却是密钥。
  if (normalize(value) !== value) return `${where}「${value}」带着 . 或 ..：请写成展开后的绝对路径`;
  if (viaProc(value)) return `${where}「${value}」经过了 /proc：这种路径在引擎进程里和在媒体进程里指向的不是同一处，判不了`;
  let real;
  try {
    real = rules.realPath(value);
  } catch (error) {
    return `${where}「${value}」解析不出真实路径（${codeOf(error)}）`;
  }
  let denial = null;
  if (scope === "storage") {
    // 「整个存储」那一档引擎护栏不限范围，这里只挡受保护的目录——秘密目录都在受保护名单里（做法同 go-wasi.mjs）。
    if (rules.isProtected(real)) denial = { code: "EACCES" };
  } else {
    try {
      // 'readFile' / 'writeFile' 不在判定函数的「只读探测」名单里：目录不会被当成「问在不在」放行，按范围判。
      rules.check(real, writing ? "rw" : "ro", writing ? "writeFile" : "readFile", process.cwd());
    } catch (error) {
      denial = error;
    }
  }
  if (denial) {
    const reason = denial && denial.code === "EACCES" ? reasonFor(rules, real, writing) : `护栏没能判定它（${codeOf(denial)}）`;
    return `${where}「${value}」${writing ? "写" : "读"}不了——${reason}。${reason === OUT_OF_SCOPE ? SCOPE_HINT : ""}`;
  }
  if (!writing) {
    inputs.add(real);
    return null;
  }
  if (inputs.has(real)) return `${where}「${value}」和输入是同一个文件：会把原片覆盖掉。产物请另起一个名字（不写 out 会放在项目目录的 .zcode/artifacts/media/ 下）`;
  if (outputs.has(real)) return `${where}「${value}」和另一个要写的文件是同一个：会互相覆盖`;
  outputs.add(real);
  return null;
}

/**
 * 判一条命令。都允许返回 null；否则返回拒绝的原因。
 * [rules] 是文件护栏的判定函数（file-guard.cjs 的 create()）；拿不到时传 null——先照常查结构（工具、参数认不认），
 * 然后「有路径参数的工具」一律拒绝（哪怕这一条恰好没带路径：缺省值落在哪也该由判定函数说了算），
 * media_status / media_cancel 不涉及路径，照常。
 */
function judgeCommand(rules, scope, tool, args, log) {
  const refuse = (message) => {
    log(`media bridge: refused ${tool}: ${message}`);
    return `${tool} 没有执行：${message}`;
  };
  const table = MEDIA_PATHS[tool];
  if (!table) return refuse(`没有这个工具`);
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return refuse(`参数要是一个 JSON 对象`);
  for (const field of Object.keys(args)) {
    const expandedInto = expandsTo(tool, field);
    if (expandedInto) return refuse(`参数 ${field} 这里不收：它是一个目录，由工具服务列成 ${expandedInto} 之后再来`);
    if (!acceptsField(tool, field)) return refuse(`参数 ${field} 不在登记过的参数里（engine/media-paths.mjs）：判不了它是不是路径，不转发`);
  }
  if (!rules && takesPaths(tool)) return refuse(`文件护栏的判定函数拿不到，带路径的命令一律不转发`);
  const inputs = new Set();
  const outputs = new Set();
  for (const slot of collectPaths(tool, args)) {
    const problem = judgeOne(rules, scope, slot, inputs, outputs);
    if (problem) return refuse(problem);
  }
  // 写文件的工具必须给出 out。不给的话产物写到哪由 :media 自己的缺省说了算，桥没判过那个位置（它的缺省曾经就是源文件本身）。
  // 经工具服务来的命令一定有（不给它就补一个默认位置）；自己连上桥发命令的，要自己给。
  if (table.write.includes("out") && (typeof args.out !== "string" || args.out.trim() === "")) return refuse(`没有给 out：产物写到哪儿得先过这里的判定（经工具服务调用时不给也行，它会补一个默认位置）`);
  // subtitle_build 同时出 VTT：还多写一个「out 换成 .vtt」的文件。
  if (tool === "subtitle_build" && args.vtt === true && typeof args.out === "string" && args.out !== "") {
    const problem = judgeOne(rules, scope, { field: "out（换成 .vtt）", mode: "write", value: vttSideCar(args.out) }, inputs, outputs);
    if (problem) return refuse(problem);
  }
  return null;
}

/**
 * 文件护栏的判定：借引擎原有的判定函数（规则只在 file-guard.cjs 里改，这里一个字不抄；做法同 terminal-gateway.mjs 的
 * makeLineJudge）。返回 judge(tool, args)：都允许返回 null，否则返回要回给调用方的拒绝原因。
 * 判定函数拿不到时返回一个「一律拒绝带路径的命令」的 judge——判不了就不放，不能悄悄退成「什么都不查」。
 */
export function makePathJudge({ engineDir, env, log = () => {} }) {
  const scope = env.ZCODE_P26_FILE_SCOPE || "downloads";
  let rules = null;
  try {
    if (!env.ZCODE_P26_APP_DIR) throw new Error("no app dir in the environment (ZCODE_P26_APP_DIR)");
    const { borrowRuleFunction } = require(join(engineDir, "guard-rules.cjs"));
    const create = borrowRuleFunction(engineDir, env);
    if (!create) throw new Error("file-guard.cjs did not provide its rule function");
    const created = create({ scope, appDir: env.ZCODE_P26_APP_DIR, env });
    for (const name of ["realPath", "check", "isProtected", "classify"]) {
      if (typeof created[name] !== "function") throw new Error(`the rule function has no ${name}()`);
    }
    rules = created;
  } catch (error) {
    // 只取错误的第一行：找不到模块的错误带着整个 require 栈，多行。
    log(`media bridge: the path check is unavailable (${String(error && error.message).split("\n")[0]}): commands that carry paths are refused`);
  }
  return (tool, args) => {
    try {
      return judgeCommand(rules, scope, tool, args, log);
    } catch (error) {
      // 检查本身出错也不能把这条消息的处理打断，更不能不吭声：记下来，按拒绝回。
      log(`media bridge: the path check failed (${error && error.message})`);
      return `${tool} 没有执行：检查路径的时候出了错`;
    }
  };
}

/**
 * 把 MCP 服务器登记进 ZCode 的配置。每次启动重写这一条（地址和令牌都会变）。
 * 免确认清单：只读、便宜的进（APPROVAL_FREE_TOOLS）；会写文件的一律要用户点确认。每次启动先把自己上次可能加过、
 * 现在不该免确认的拿掉，再加该免确认的（写法同 cli/server.mjs 的 registerCliServer）。
 */
function registerMcpServer({ home, nodeBin, engineDir, port, token, log }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    // 读不懂就当成空配置写回去，会把用户别的 MCP、免确认清单、登录令牌一起冲掉；原文件一个字节都不动。
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; the media tools are not registered and the file was left untouched`);
    return;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[MCP_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "media-mcp.mjs")],
    env: { ZCODE_MEDIA_BRIDGE_PORT: String(port), ZCODE_MEDIA_BRIDGE_TOKEN: token },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  const fullName = (tool) => `mcp__${MCP_SERVER_NAME}__${tool}`;
  disallowTools(config, Object.keys(MEDIA_PATHS).filter((tool) => !APPROVAL_FREE_TOOLS.includes(tool)).map(fullName));
  allowTools(config, APPROVAL_FREE_TOOLS.map(fullName));
  try {
    writeZcodeConfig(home, config);
    log(`media tools registered (${MEDIA_TOOLS.length} tools + media_status / media_cancel; without approval: ${APPROVAL_FREE_TOOLS.join(", ")})`);
  } catch (error) {
    log(`cannot write the ZCode config; the media tools are not registered: ${error.message}`);
  }
}

/** 一次命令等多久：看模型给的 timeoutMs（上限 600 秒），再留余量。 */
export function commandTimeoutMs(tool, args, timeouts = DEFAULT_TIMEOUTS) {
  const wanted = Number(args && args.timeoutMs);
  const base = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, timeouts.maxMs) : timeouts.defaultMs;
  return base + timeouts.marginMs;
}

/**
 * 起桥。返回 { port, token, close }。
 * [env] 是引擎自己的环境：文件访问范围（ZCODE_P26_FILE_SCOPE）和 App 目录（ZCODE_P26_APP_DIR）从它拿。
 * [timeouts] 只在开发机的测试里改（正式的要等 90 秒）。
 */
export function startMediaBridge({
  home,
  nodeBin,
  engineDir,
  log = () => {},
  env = process.env,
  startTimeoutMs = START_TIMEOUT_MS,
  timeouts = DEFAULT_TIMEOUTS,
}) {
  const token = randomBytes(32).toString("hex");
  let media = null;
  const uis = new Set();
  /** 在途的命令：id → { socket, timer, tool, args, sent }。 */
  const pending = new Map();
  // 判路径用的是文件护栏同一个判定函数：桥是 :media 唯一的入口，不管命令从哪个连接来都要过它（见文件头）。
  const judge = makePathJudge({ engineDir, env, log });

  const send = (socket, message) => {
    if (socket.destroyed) return;
    socket.write(`${JSON.stringify(message)}\n`);
  };

  /** 叫 :media 停下一条已经在跑的命令（按 id 取消、删掉半截产物）。 */
  const cancel = (id) => {
    if (media && !media.destroyed) send(media, { kind: "cancel", id });
  };

  /** 一次命令的时限从「发给 :media」那一刻起算。 */
  function armCommandTimeout(id, entry, tool, args) {
    entry.sent = true;
    const timeoutMs = commandTimeoutMs(tool, args, timeouts);
    entry.timer = setTimeout(() => {
      pending.delete(id);
      // 这边不等了，那边还在跑、还占着「同一时刻只跑一个重活」的锁：同时叫它停下。
      cancel(id);
      send(entry.socket, {
        kind: "result",
        id,
        ok: false,
        error: { code: "timeout", message: `${tool} 超过 ${Math.round(timeoutMs / 1000)} 秒没有结果`, sideEffect: "uncertain" },
      });
    }, timeoutMs);
  }

  function holdUntilMediaStarts(message, socket) {
    if (uis.size === 0) {
      send(socket, { kind: "result", id: message.id, ok: false, error: { code: "media_unreachable", message: "媒体进程没有在运行（App 要开着）" } });
      return;
    }
    const alreadyWaiting = [...pending.values()].some((entry) => !entry.sent);
    const entry = { socket, timer: null, tool: message.tool, args: message.args ?? {}, sent: false };
    pending.set(message.id, entry);
    entry.timer = setTimeout(() => {
      pending.delete(message.id);
      send(socket, {
        kind: "result",
        id: message.id,
        ok: false,
        error: { code: "media_unreachable", message: `媒体进程没能启动（等了 ${Math.round(startTimeoutMs / 1000)} 秒没连上）` },
      });
    }, startTimeoutMs);
    if (!alreadyWaiting) for (const ui of uis) send(ui, { kind: "start" });
  }

  function reply(socket, id, message) {
    const entry = pending.get(id);
    if (entry) clearTimeout(entry.timer);
    pending.delete(id);
    send(socket, { kind: "result", id, ...message });
  }

  function failAll(reason) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      send(entry.socket, { kind: "result", id, ok: false, error: { code: "media_unreachable", message: reason } });
    }
  }

  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.setNoDelay(true);
    let buffer = "";
    let role = null;
    socket.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line === "") continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (role === null) {
          if (message.kind !== "hello" || !sameToken(message.token, token) || !["media", "mcp", "ui"].includes(message.role)) {
            log(`media bridge: rejected a connection (${message.kind}/${message.role})`);
            socket.destroy();
            return;
          }
          role = message.role;
          if (role === "media") {
            if (media && media !== socket) media.destroy();
            media = socket;
          } else if (role === "ui") {
            uis.add(socket);
          }
          send(socket, { kind: "welcome" });
          if (role === "media") {
            for (const [id, entry] of pending) {
              if (entry.sent) continue;
              clearTimeout(entry.timer);
              armCommandTimeout(id, entry, entry.tool, entry.args);
              send(socket, { kind: "cmd", id, tool: entry.tool, args: entry.args });
            }
          }
          continue;
        }
        if (role === "mcp" && message.kind === "cmd" && typeof message.id === "string") {
          if (pending.has(message.id)) continue;
          // 先过护栏，再看 :media 在不在：要拒的命令不去把 :media 拉起来，也不记进在途的命令。
          const refusal = judge(message.tool, message.args);
          if (refusal) {
            send(socket, { kind: "result", id: message.id, ok: false, error: { code: "denied", message: refusal } });
            continue;
          }
          if (!media || media.destroyed) {
            holdUntilMediaStarts(message, socket);
            continue;
          }
          const entry = { socket, timer: null, tool: message.tool, args: message.args ?? {}, sent: false };
          pending.set(message.id, entry);
          armCommandTimeout(message.id, entry, message.tool, entry.args);
          send(media, { kind: "cmd", id: message.id, tool: message.tool, args: entry.args });
          continue;
        }
        if (role === "media" && message.kind === "result" && typeof message.id === "string") {
          const entry = pending.get(message.id);
          if (!entry) continue;
          reply(entry.socket, message.id, {
            ok: message.ok === true,
            ...(message.ok === true ? { result: message.result ?? {} } : { error: message.error ?? { code: "execution_error", message: "unknown error" } }),
          });
          continue;
        }
        // 任务的进度：从 media 转发给发起它的那个 MCP 连接（media-mcp.mjs 记着 jobId 和连接的关系）。
        if (role === "media" && message.kind === "progress" && typeof message.id === "string") {
          const entry = pending.get(message.id);
          if (!entry) continue;
          send(entry.socket, { kind: "progress", id: message.id, progress: message.progress ?? {} });
        }
      }
    });
    socket.on("close", () => {
      if (role === "media") {
        if (media === socket) media = null;
        failAll("媒体进程断开了（可能被杀掉或者 App 关了）");
      } else if (role === "ui") {
        uis.delete(socket);
      } else if (role === "mcp") {
        for (const [id, entry] of pending) {
          if (entry.socket !== socket) continue;
          clearTimeout(entry.timer);
          pending.delete(id);
          // 等这条命令的连接断了，结果没人要了：已经发给 :media 的要叫它停下；还没发的（在等它启动）直接丢。
          if (entry.sent) cancel(id);
        }
      }
    });
    socket.on("error", () => {});
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const { port } = server.address();
      log(`media bridge listening on ${HOST}:${port}`);
      try {
        writeJson(join(home, ".zcode", "media-bridge.json"), { port, token });
      } catch (error) {
        log(`cannot write ~/.zcode/media-bridge.json: ${error.message}`);
      }
      // 这里已经在 listen 的回调里了：抛出去的错 main.mjs 那层 try 接不到，会直接把引擎进程带死。登记不成只记日志。
      try {
        registerMcpServer({ home, nodeBin, engineDir, port, token, log });
      } catch (error) {
        log(`cannot register the media tools: ${error && error.message ? error.message : error}`);
      }
      resolve({
        port,
        token,
        close: () => {
          if (media) media.destroy();
          for (const ui of uis) ui.destroy();
          for (const entry of pending.values()) clearTimeout(entry.timer);
          pending.clear();
          server.close();
        },
      });
    });
  });
}
