// 终端网关（1.5.8，用户 2026-12-08 提的「项目列表第四个标签：终端」）。
//
// 这是引擎自己的一个模块，**不给上游代码打补丁**（用户：「不是打补丁，是更新」）。上游的终端服务（服务端里的
// terminalService + 前端的 xterm）这里照着做了同样的事：开伪终端、收发数据、改大小、进程退出；设置（终端字体、
// 跟随 App 主题的配色、字号）也照它接。区别在于这里多了一样上游没有、而我们定为红线的东西——护栏。
//
// 为什么必须自己做：上游的终端是服务端直接 forkpty 出来的交互式 shell，引擎的护栏只装在模型的子进程里、只认
// `bash -c`，交互式终端完全绕开它（见 docs/01 A40、tools/test-terminal-guard.cjs）。所以护栏是这个模块的一部分。
//
// 结构：
//   界面的终端页（xterm）── WebSocket ──→ 这个网关 ── node-pty ──→ 伪终端里的 bash
//   浏览器里的 WebSocket 加不了自定义请求头，所以走这里的回环地址 + 令牌（?token=），不走服务端的 /ws/host。
//
// 协议（一条消息一个 JSON，和浏览器那条桥一个风格）：
//   页面 → 网关：{ t: "probe" }                          这台手机能不能开终端（设置页的自检用）
//              { t: "open", cwd, cols, rows }            开一个终端
//              { t: "input", id, data }                  敲的字
//              { t: "resize", id, cols, rows }
//              { t: "close", id }
//   网关 → 页面：{ t: "probed", ok, reason? }            自检的结果
//              { t: "opened", id, shell } / { t: "failed", reason }
//              { t: "data", id, data }                   终端的输出
//              { t: "exit", id, code, signal? }          进程退出了
//              { t: "refused", reason }                  有一行输入被护栏拦下了（原因同时印在终端里）
//
// 护栏有两层（和模型跑命令、编出来的 C 程序是同一套，见 tools/native/guard.c）：
//   1. 每一行输入在把回车送进终端之前先过引擎原有的两个判定函数（hardline.checkCommand、file-guard 的
//      offendingPath）——规则和模型那边一字不差；被拒就不送回车，把原因印在终端里，再送一个 Ctrl-U 清掉这一行。
//      这一层只看字面：按上下键翻历史、用快捷键改过、在别的前缀后面拼出来的命令，它跟不上了就不判，交给下一层。
//   2. 伪终端里的 bash 整棵进程树都套着原生护栏（LD_PRELOAD libzcguard.so + 规则文件）：按真实路径判文件访问、
//      启动程序时过命令底线。护栏库或规则文件不在，这个网关就不开终端（probe 回「护栏没装上」）——
//      用户定的红线：护栏没做通，完整终端不能给。
//
// 对用户只说实测出来的强度：挡得住误操作和一般的绕法，挡不住存心钻研的人。

import { createServer } from "node:http";
import { createRequire } from "node:module";
import { statSync, readFileSync, readlinkSync, existsSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);

const TERMINAL_NAME = "xterm-256color";
const PROBE_TIMEOUT_MS = 8_000;

/** 用户在终端里看到的拦截原因（引擎那两份说明是写给模型看的，这里换成给人看的一两句）。 */
export function scopeNotice(offending, scope) {
  return `[护栏] 这条命令没有执行：它要碰允许范围之外的位置 ${offending}。当前允许的范围是` +
    (scope === "storage" ? "整个存储" : "工作区和 Download 文件夹") +
    "。要访问别的地方，请到「设置 → 权限 → 文件访问范围」里调整。";
}

export function floorNotice(verdict) {
  return `[护栏] 这条命令没有执行（规则：${verdict.rule}）：它会${verdict.summary}。涂鸦zcode 永远不会运行这类命令——用户同意也不行。`;
}

/**
 * 「每一行输入先过护栏」的状态机。纯逻辑，单测在 tools/test-terminal-gateway.cjs。
 *
 * 跟着记「这一行到目前为止敲了什么」：退格删一个字、Ctrl-U / Ctrl-C 清空、回车交出去判。
 * 跟不来的情况（ESC 开头的按键序列：上下键翻历史、左右移光标；Ctrl-W 删一个词）把这一行标成「看不明白了」，
 * 到回车的时候 [judge] 会被告知这一点，由它决定放不放——不拿看不明白的字去判，那会误伤。
 *
 * [judge](line, blind) 返回拦截原因（字符串）或者 null；[onRefuse](reason) 在拦下的时候被调。
 */
export function createLineGate({ judge, onRefuse = () => {} }) {
  let pending = "";
  let blind = false;
  // ESC 后面跟的那一串（按键序列）。收尾规则：在参数位（ESC [ 之后）是 0x40–0x7E 才算完；
  // 不是 ESC [ 开头的（ESC O A 这种）第二个字符就是收尾。以前一律用 0x40–0x7E 判，'D' 会被当成收尾，
  // 序列后面紧跟的字（比如方向键之后敲的 ls 里的 l）就被吞进序列里了——开发机测试抓到的。
  let escape = null;
  return {
    /** 喂一块输入，返回应该真正送进终端的那部分。 */
    feed(text) {
      let forward = "";
      for (const char of text) {
        const code = char.charCodeAt(0);
        if (escape !== null) {
          // ESC 之后到「收尾字节」为止都是按键序列，原样送，不算进这一行的字。
          // 三种形状：ESC 加一个字符（收尾在第 2 个）；ESC [ … （CSI，收尾是 0x40–0x7E）；ESC O … （SS3，同上）。
          // 引导符本身（[ 和 O）也在 0x40–0x7E 里，所以不能拿它当收尾。
          escape += char;
          forward += char;
          const csi = escape.startsWith("\x1b[") || escape.startsWith("\x1bO");
          const ends = csi ? escape.length > 2 && code >= 0x40 && code <= 0x7e : escape.length >= 2;
          if (ends) {
            // 粘贴的开始 / 结束标记（Bracketed Paste）不算「跟不明白了」：粘进来的字我们一个个都看得到。
            if (escape !== "\x1b[200~" && escape !== "\x1b[201~") blind = true;
            escape = null;
          }
          continue;
        }
        if (char === "\t") {
          // Tab 多半是补全：补出来什么我们看不到，这一行之后不按字面判。
          blind = true;
          forward += char;
          continue;
        }
        if (char === "\r" || char === "\n") {
          const line = pending;
          pending = "";
          const refusesBlind = blind;
          blind = false;
          const reason = line.trim() ? judge(line, refusesBlind) : null;
          if (reason) onRefuse(reason);
          else forward += "\r"; // 回车一律按回车送（粘贴进来的换行也当回车）
        } else if (char === "\x7f" || char === "\x08") { // 退格
          pending = Array.from(pending).slice(0, -1).join("");
          forward += char;
        } else if (char === "\x15" || char === "\x03") { // Ctrl-U 清行、Ctrl-C：这一行肯定空了
          pending = "";
          forward += char;
        } else if (char === "\x17") { // Ctrl-W 删一个词：删到哪儿算不准
          blind = true;
          forward += char;
        } else if (char === "\x1b") {
          // 起始状态里带上 ESC 本身：后面拼出来的才是完整的 "[200~" 这种（粘贴标记要比对整串）。
          escape = "\x1b";
          forward += char;
        } else if (code >= 0x20) {
          pending += char;
          forward += char;
        } else {
          forward += char;
        }
      }
      return forward;
    },
    /** 现在这一行到目前为止的字（排查用）。 */
    current() {
      return pending;
    },
  };
}

/** 终端进程的环境：继承引擎的，再加上终端自己的几样。 */
export function terminalEnvironment(base, { guardLib = "", guardRules = "", guardMode = "", terminfo = "" } = {}) {
  const env = { ...base, TERM: TERMINAL_NAME, COLORTERM: "truecolor" };
  if (terminfo) env.TERMINFO_DIRS = terminfo;
  if (guardLib && guardRules) {
    env.LD_PRELOAD = guardLib;
    env.ZCODE_GUARD_RULES = guardRules;
    if (guardMode) env.ZCODE_GUARD_MODE = guardMode;
  }
  return env;
}

/** 命令底线要读脚本时用（它只读小的 shell 脚本）。这个进程是服务端自己，不受护栏约束。 */
function readScript(file) {
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > 256 * 1024) return undefined;
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * 第一层护栏的判定：引擎原有的两个判定函数（规则只在它们那儿改，这里一个字不抄）。
 * 返回 judge(line, blind, cwd)。护栏的模块不在、或者范围是「整个存储」（引擎护栏这一档不判范围）时返回 null。
 */
export function makeLineJudge({ engineDir, env, log = () => {} }) {
  const scope = env.ZCODE_P26_FILE_SCOPE || "downloads";
  try {
    const { borrowRuleFunction } = require(join(engineDir, "guard-rules.cjs"));
    const hardline = require(join(engineDir, "hardline.cjs"));
    if (scope === "storage") {
      // 不限制范围：只剩命令底线。
      return (line, blind, cwd) => (blind ? null : verdictToNotice(hardline.checkCommand(line, { cwd, env, readFile: readScript }), hardline));
    }
    const create = borrowRuleFunction(engineDir, env);
    if (!create) throw new Error("file-guard.cjs did not provide its rule function");
    const rules = create({ scope, appDir: env.ZCODE_P26_APP_DIR, env });
    return (line, blind, cwd) => {
      if (blind) return null; // 这一行我们跟不明白了：不拿它判，交给原生护栏。
      const notice = verdictToNotice(hardline.checkCommand(line, { cwd, env, readFile: readScript }), hardline);
      if (notice) return notice;
      const offending = rules.offendingPath(line, cwd, { HOME: env.HOME });
      return offending ? scopeNotice(offending, scope) : null;
    };
  } catch (error) {
    log(`terminal gateway: the line check is unavailable (${error && error.message})`);
    // 判不了就不放：这一层是红线的一半，不能悄悄退成「什么都不查」。
    return () => "[护栏] 检查这一行的时候出了错，这条命令没有执行。";
  }
}

function verdictToNotice(verdict, hardline) {
  return verdict === undefined ? null : floorNotice(verdict, hardline);
}

/** 起网关。返回 { port, token, close }。任何一步起不来都抛错，由 main.mjs 记日志、不影响 ZCode 本身启动。 */
export function startTerminalGateway({
  engineDir,
  env = process.env,
  log = () => {},
  // 下面三个只在开发机的测试里替换（那里没有 ws 和 node-pty，也不想要真的判定函数）。
  WebSocketServer: WebSocketServerOption = null,
  pty: ptyOption = null,
  judge: judgeOption = null,
} = {}) {
  const host = "127.0.0.1";
  const token = randomToken();
  const enabled = env.ZCODE_TERMINAL_ENABLED === "1";

  // 护栏的第二半。它不在，终端就不开（红线）。
  const guardLib = env.ZCODE_NATIVE_DIR ? join(env.ZCODE_NATIVE_DIR, "libzcguard.so") : "";
  // 规则文件的位置：引擎启动时写好的那个；万一没传进来（启动顺序、老的调用方），按固定位置找一次。
  const guardRules = env.ZCODE_GUARD_RULES ||
    (env.ZCODE_P26_APP_DIR ? join(env.ZCODE_P26_APP_DIR, "files", "run", "guard-rules.json") : "");
  const guardReady = Boolean(guardLib && existsSync(guardLib) && guardRules && existsSync(guardRules));
  if (!guardReady) log(`terminal gateway: the guard is not complete (library ${guardLib || "missing"}, rules ${guardRules || "missing"}): terminals will not open`);

  const baseJudge = judgeOption || makeLineJudge({ engineDir, env, log });
  const spawnOptions = () => ({
    guardLib,
    guardRules,
    guardMode: env.ZCODE_GUARD_MODE,
    terminfo: env.ZCODE_BUILD_TOOLS_DIR && existsSync(join(env.ZCODE_BUILD_TOOLS_DIR, "terminfo")) ? join(env.ZCODE_BUILD_TOOLS_DIR, "terminfo") : "",
  });
  const shell = () => (env.SHELL && existsSync(env.SHELL) ? env.SHELL : "/system/bin/sh");

  let ptyPromise = null;
  function loadPty() {
    if (ptyOption) return Promise.resolve(ptyOption);
    ptyPromise ??= new Promise((resolve, reject) => {
      try {
        resolve(require("node-pty"));
      } catch (error) {
        reject(error);
      }
    });
    return ptyPromise;
  }

  /** id → { pty, pid, socket, gate, directory } */
  const sessions = new Map();
  let nextId = 1;

  function send(socket, message) {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(message));
  }

    function closeSession(session) {
    if (!session || session.closed) return;
    session.closed = true;
    sessions.delete(session.id);
    try {
      session.pty.kill();
    } catch {
      /* 已经退出了 */
      }
  }

  function openSession(socket, { cwd, cols, rows }) {
    if (!enabled) return Promise.reject(new Error("the terminal is switched off"));
    if (!guardReady) return Promise.reject(new Error("the guard is not complete"));
    return loadPty().then(nodePty => {
      const directory = cwd && existsSync(cwd) ? cwd : env.HOME || "/";
      const id = String(nextId++);
      const ptyProcess = nodePty.spawn(shell(), [], {
        name: TERMINAL_NAME,
        cols: Math.max(Number(cols) || 80, 2),
        rows: Math.max(Number(rows) || 24, 1),
        cwd: directory,
        // ZCODE_PROJECT_DIR：终端对应的那个项目的根目录。上游给模型的每条命令都设了这个变量；go 这类按项目分缓存的函数靠它
        // 知道「当前是哪个项目」（go-tools.mjs）。终端里也照给，用户在这里敲 go 和模型敲的落在同一个地方。
        env: { ...terminalEnvironment(env, spawnOptions()), ZCODE_PROJECT_DIR: directory },
        encoding: "utf8",
      });
      const session = { id, pty: ptyProcess, pid: ptyProcess.pid, socket, directory, closed: false, pendingRefusals: [] };
      // 当前目录按 shell 进程的真实目录算（它自己 cd 过也跟得上）；读不到就用开终端时给的那个。
      session.gate = createLineGate({
        judge: (line, blind) => {
          let current = session.directory;
          try {
            current = readlinkSync(`/proc/${ptyProcess.pid}/cwd`) || current;
          } catch {
            /* 进程已经换了：用记着的 */
          }
          try {
            return baseJudge(line, blind, current);
          } catch (error) {
            // 检查本身出错不能把这一条消息的处理打断（更不能不吭声）：记下来，并把原因交给页面。
            log(`terminal gateway: the line check failed (${error && error.message})`);
            return `[护栏] 检查这一行的时候出了错，没有执行：${error && error.message ? error.message : error}`;
          }
        },
        // 先排着：这一块里的字要先进终端（屏幕上和用户敲的一致），再提示、再清行。
        onRefuse: reason => session.pendingRefusals.push(reason),
      });
      sessions.set(id, session);
      ptyProcess.onData(data => send(socket, { t: "data", id, data }));
      ptyProcess.onExit(({ exitCode, signal }) => {
        session.closed = true;
        sessions.delete(id);
        send(socket, { t: "exit", id, code: exitCode, signal: signal ?? undefined });
      });
      return { id, shell: shell() };
    });
  }

  /** 自检：护栏在不在、能不能开一个伪终端并跑完一条命令。 */
  function probe() {
    if (!guardReady) return Promise.resolve({ ok: false, reason: "guard" });
    return loadPty()
      .then(
        nodePty =>
          new Promise(resolve => {
            let done = false;
            const finish = result => {
              if (done) return;
              done = true;
              resolve(result);
            };
            let spawned;
            try {
              spawned = nodePty.spawn(shell(), ["-c", "exit 0"], {
                name: TERMINAL_NAME,
                cols: 24,
                rows: 8,
                cwd: env.HOME || "/",
                env: terminalEnvironment(env, spawnOptions()),
                encoding: "utf8",
              });
            } catch (error) {
              finish({ ok: false, reason: error && error.message ? error.message : String(error) });
              return;
            }
            spawned.onExit(({ exitCode }) => finish(exitCode === 0 ? { ok: true } : { ok: false, reason: `shell exited with ${exitCode}` }));
            setTimeout(() => {
              try {
                spawned.kill();
              } catch {
                /* 已经退出了 */
              }
              finish({ ok: false, reason: "timeout" });
            }, PROBE_TIMEOUT_MS);
          }),
        error => ({ ok: false, reason: error && error.message ? error.message : String(error) }),
      );
  }

  function randomToken() {
    return require("node:crypto").randomBytes(24).toString("base64url");
  }

  const server = createServer((request, response) => {
    response.writeHead(404);
    response.end();
  });
  if (!WebSocketServerOption) throw new Error("startTerminalGateway needs a WebSocket server implementation");
  const sockets = new WebSocketServerOption({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url, "http://localhost");
    if (url.searchParams.get("token") !== token || url.pathname !== "/terminal") {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, client => sockets.emit("connection", client, request));
  });
  sockets.on("connection", socket => {
    // 一次只给一个页面服务：新页面来了，旧页面的终端都收掉（它多半是配置变了之后的重载）。
    for (const session of [...sessions.values()]) if (session.socket !== socket) closeSession(session);
    socket.on("message", raw => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message.t === "probe") {
        probe().then(result => send(socket, { t: "probed", ...result }));
        return;
      }
      if (message.t === "open") {
        openSession(socket, message)
          .then(({ id, shell: started }) => send(socket, { t: "opened", id, shell: started }))
          .catch(error => send(socket, { t: "failed", reason: error && error.message ? error.message : String(error) }));
        return;
      }
      const session = sessions.get(String(message.id));
      if (!session) return;
      if (message.t === "input") {
        const raw = String(message.data ?? "");
        if (raw.includes("\r") || raw.includes("\n")) log(`terminal gateway: enter (${raw.length} chars)`);
        const forward = session.gate.feed(raw);
        try {
          if (forward) session.pty.write(forward);
          // 被拦下的行：这时候用户敲的字已经在屏幕上了，另起一行说原因，再送一个 Ctrl-U 把那一行清掉。
          for (const reason of session.pendingRefusals.splice(0)) {
            send(session.socket, { t: "refused", reason });
            session.pty.write(`\r\n${reason}\r\n\x15`);
          }
        } catch {
          /* 终端已经关了 */
        }
      } else if (message.t === "resize") {
        try {
          session.pty.resize(Math.max(Number(message.cols) || 2, 2), Math.max(Number(message.rows) || 1, 1));
        } catch {
          /* 还没起来就改大小会报错，忽略 */
        }
      } else if (message.t === "close") {
        closeSession(session);
      }
    });
    socket.on("close", () => {
      for (const session of [...sessions.values()]) if (session.socket === socket) closeSession(session);
    });
    socket.on("error", () => {
      for (const session of [...sessions.values()]) if (session.socket === socket) closeSession(session);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      log(`terminal gateway listening on ${host}:${port} (enabled ${enabled}, guard ${guardReady ? "ready" : "NOT ready"})`);
      resolve({ port, token, close: () => new Promise(done => server.close(() => done())) });
    });
  });
}
