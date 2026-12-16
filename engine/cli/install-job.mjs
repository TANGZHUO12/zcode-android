// 单例异步安装任务管理器（1.6.7），给 engine/cli/http.mjs 用。
//
// 同一时刻只能有一个安装任务在跑；第二个请求立刻返回人话：
//   { ok: false, error: "正在装「X」，等它装完再试。同一时刻只能装一个。" }
// 进度阶段：download | verify | unpack | swap | done | failed，带 received / total。
// 回给设置页的两句话用 t() 取（engine/i18n）：设置页经 cli/http.mjs 进来时按界面语言。「正在装」里带的工具名也一样按界面语言
// （cli/catalog-text.mjs）。
import { t } from "../i18n/index.mjs";
import { catalogText } from "./catalog-text.mjs";
import { catalogEntry } from "./state.mjs";
import { installTool, listNames } from "./install.mjs";

let currentJob = null;
let currentPromise = null;

function isActive(job) {
  return Boolean(job && job.phase !== "done" && job.phase !== "failed");
}

/**
 * 启动一个异步安装任务。立刻返回 { ok: true } 或 { ok: false, error }。
 * @param {string} name 清单里的工具名
 * @param {{
 *   appDir: string,
 *   cacheDir: string,
 *   log?: (message: string) => void,
 *   onDone?: (result: any) => void | Promise<void>,
 *   downloadTimeoutMs?: number,
 *   idleTimeoutMs?: number,
 *   speedtestTimeoutMs?: number,
 *   statfsImpl?: Function,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function startInstallJob(name, options) {
  const wanted = String(name ?? "").trim();
  if (isActive(currentJob)) {
    const running = catalogEntry(currentJob.name);
    return {
      ok: false,
      error: t("cli.anotherInstalling", { name: catalogText(running, "displayName", running?.displayName ?? currentJob.name) }),
    };
  }
  const entry = catalogEntry(wanted);
  if (!entry) {
    const names = listNames().join(t("cli.listSeparator"));
    return {
      ok: false,
      error: t("cli.notInCatalogInstall", { name: wanted, names }),
    };
  }

  const total = entry.downloadBytes ?? entry.bytes ?? 0;
  const job = {
    name: entry.name,
    phase: "download",
    received: 0,
    total,
    error: null,
  };
  currentJob = job;

  const { onDone, ...installOptions } = options;
  currentPromise = Promise.resolve()
    .then(() =>
      installTool(entry.name, {
        ...installOptions,
        onProgress: ({ phase, received, total: nextTotal }) => {
          if (currentJob !== job) return;
          if (phase) job.phase = phase;
          if (typeof received === "number") job.received = received;
          if (typeof nextTotal === "number") job.total = nextTotal;
        },
      }),
    )
    .then(async (result) => {
      if (typeof onDone === "function") {
        await onDone(result);
      }
      if (currentJob === job) {
        job.phase = "done";
        job.received = job.total;
        job.error = null;
      }
      return result;
    })
    .catch((error) => {
      if (currentJob === job) {
        job.phase = "failed";
        job.error = error && error.message ? String(error.message) : String(error);
      }
    });

  return { ok: true };
}

/** 获取当前安装任务状态（没有任务时返回 null）。 */
export function getInstallJob() {
  if (!currentJob) return null;
  return {
    name: currentJob.name,
    phase: currentJob.phase,
    received: currentJob.received,
    total: currentJob.total,
    error: currentJob.error,
  };
}

/** 等待当前安装任务结束（主要给测试用）。 */
export async function waitForInstallJob() {
  if (currentPromise) await currentPromise;
  return getInstallJob();
}

/** 清理已结束的任务记录（进行中的任务不会被清）。 */
export function clearFinishedJob() {
  if (currentJob && !isActive(currentJob)) {
    currentJob = null;
    currentPromise = null;
  }
}
