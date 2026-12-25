// 受控 JS 调试器目标端引导模块（经 --import 在业务入口加载前执行）。
// 硬约束：
// - 首个 await 之前完成 execArgv / NODE_OPTIONS / 敏感环境清理（精确按自身路径 URL 匹配，绝不 endsWith），
//   并在 Linux/Android 同步自验本进程不可 dump（规则见 proc-status.mjs：有 Dumpable 行看它，没有就看 /proc 文件属主；
//   不是 0 或定不了立即失败杀组退出）。
// - 非主线程（如业务脚本自己 new Worker 且未过滤时）：只做同样的 execArgv / NODE_OPTIONS 清理，不碰 fd3、不建 Worker。
// - 主线程绝不读 fd3（也不写）：fd3 完全归控制 Worker 独占；主线程只通过 MessagePort 收 Worker 的 gate-release。
import { Worker, isMainThread } from "node:worker_threads";
import fs from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanExecArgvTokens, cleanNodeOptionsEnv, stripSensitiveEnvInPlace } from "./env-rules.mjs";
import { readSelfProcStatus } from "./proc-status.mjs";

const GATE_TIMEOUT_MS = 20_000; // 门控超时：固定常量且 timer 不 unref（防死等/防被脚本篡改）
const BOOT_FAIL_EXIT_CODE = 88;
const DUMPABLE_FAIL_EXIT_CODE = 86;

function realpathOrSelf(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

const SELF_PATH = fileURLToPath(import.meta.url);
const SELF_REAL = realpathOrSelf(SELF_PATH);
const ENGINE_DIR_FROM_SELF = dirname(dirname(SELF_REAL));
const SELF_INFO = Object.freeze({
  selfPath: SELF_PATH,
  selfReal: SELF_REAL,
  selfUrl: import.meta.url,
  guardPreloadReals: ["file-guard.cjs", "android-env.cjs"]
    .map((name) => realpathOrSelf(`${ENGINE_DIR_FROM_SELF}/${name}`))
    .filter(Boolean),
});

// ── 首个 await 之前同步完成全部清理与「不可 dump」自验 ──
process.execArgv = cleanExecArgvTokens(Array.isArray(process.execArgv) ? process.execArgv : [], SELF_INFO);
if (typeof process.env.NODE_OPTIONS === "string") {
  const nextNodeOptions = cleanNodeOptionsEnv(process.env.NODE_OPTIONS, SELF_INFO);
  if (nextNodeOptions) process.env.NODE_OPTIONS = nextNodeOptions;
  else delete process.env.NODE_OPTIONS;
}
stripSensitiveEnvInPlace(process.env);

if (isMainThread) {
  const self = readSelfProcStatus();
  if (self.linuxLike && self.dumpable !== 0) {
    // 把两项原始读数都写出来：哪个内核上再出问题，看 stderr 就知道是哪一路判据没对上。
    try { fs.writeSync(2, `zcode_js bootstrap: Dumpable self-check failed (dumpable=${self.dumpable}; ${self.detail}); aborting target\n`); } catch { /* 忽略 */ }
    try { process.kill(-process.pid, "SIGKILL"); } catch { /* 忽略 */ }
    process.exit(DUMPABLE_FAIL_EXIT_CODE);
  }

  const workspaceReal = realpathOrSelf(process.env.ZCODE_JS_WS || process.cwd());
  try { delete process.env.ZCODE_JS_WS; } catch { /* 忽略 */ }

  let gateDone = false;
  let releaseGateResolve = null;
  let gateTimer = null;
  const gatePromise = new Promise((resolveGate) => {
    releaseGateResolve = resolveGate;
  });

  const failBeforeGate = (reason) => {
    if (gateDone) return;
    gateDone = true;
    if (gateTimer) clearTimeout(gateTimer);
    try { fs.writeSync(2, `zcode_js bootstrap: control gate failed closed: ${String(reason).slice(0, 200)}\n`); } catch { /* 忽略 */ }
    try { process.kill(-process.pid, "SIGKILL"); } catch { /* 忽略 */ }
    process.exit(BOOT_FAIL_EXIT_CODE);
  };

  gateTimer = setTimeout(() => failBeforeGate("gate timeout"), GATE_TIMEOUT_MS);
  // 明确不 unref gateTimer：主线程必须等门控放行，不能因为没有任何 ref 句柄而提前自然退出 0。

  const worker = new Worker(new URL("./controller-worker.mjs", import.meta.url), {
    execArgv: [],
    workerData: { workspaceReal, pgid: process.pid },
  });

  worker.on("message", (msg) => {
    if (gateDone) return;
    if (msg && typeof msg === "object" && msg.type === "gate-release") {
      gateDone = true;
      if (gateTimer) clearTimeout(gateTimer);
      releaseGateResolve();
    }
  });
  worker.on("messageerror", () => failBeforeGate("worker messageerror before gate release"));
  worker.on("error", (error) => {
    if (!gateDone) failBeforeGate(`worker error before gate release: ${error && error.message ? error.message : error}`);
    // 门控放行后 Worker 异常退出会断开 fd3，由 broker 的 EOF/超时监控负责杀整组。
  });
  worker.on("exit", (code) => {
    if (!gateDone) failBeforeGate(`worker exited before gate release (code=${code})`);
  });

  // Worker 不阻止主线程自然退出：业务跑完后主线程事件循环排空即退出（pgid 残留由 broker 在 exit 时回收）。
  worker.unref();
  await gatePromise;
}
