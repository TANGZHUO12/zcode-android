// 多源下载与校验（1.6.7）。
//
// 规则：
//   - urls 逐个试：多个源时先并发取一小段测速挑快的；失败或太慢换下一个。
//   - 流式边下边算 sha256、边计字节，超过 expectedBytes 立刻中止。
//   - 总时限默认 600,000 ms（10 分钟），30,000 ms 没有新字节算卡死。
//   - 下完核对字节数和 sha256，不符立刻删包；任何来源都一样校验。
//   - 返回实际用了哪个地址：{ url, bytes, sha256 }。
//   - 出错一律抛带中文人话的 Error。
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_TOTAL_TIMEOUT_MS = 600_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_SPEEDTEST_TIMEOUT_MS = 5_000;
const SPEEDTEST_PROBE_BYTES = 128 * 1024;

function durationText(ms) {
  return ms >= 1_000 ? `${Math.round(ms / 1_000)} 秒` : `${ms} 毫秒`;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 等写流排空；出错或超时就抛中文错，避免磁盘满时永久挂起。 */
function waitForDrain(out, limitMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`写安装包的时候卡住了（${durationText(limitMs)}没有写进去）：存储空间满了吗？`)),
      limitMs,
    );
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
 * 对多个下载地址并发取一小段测速，按「可用优先、速度从快到慢、原序兜底」排序。
 * 只有一个地址时跳过测速直接返回。
 */
export async function rankUrls(urls, { fetchImpl = fetch, speedtestTimeoutMs = DEFAULT_SPEEDTEST_TIMEOUT_MS, log = () => {} } = {}) {
  if (urls.length <= 1) return urls.slice();
  const measured = await Promise.all(
    urls.map(async (url, index) => {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), speedtestTimeoutMs);
      timer.unref?.();
      try {
        const response = await fetchImpl(url, {
          redirect: "follow",
          headers: { Range: `bytes=0-${SPEEDTEST_PROBE_BYTES - 1}` },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        let bytes = 0;
        if (response.body) {
          const reader = response.body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              bytes += value.length;
              if (bytes >= SPEEDTEST_PROBE_BYTES) break;
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
        }
        const seconds = Math.max(0.02, (Date.now() - started) / 1000);
        return { url, index, ok: true, bps: bytes / seconds, error: null };
      } catch (error) {
        return { url, index, ok: false, bps: 0, error: error && error.message ? error.message : String(error) };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  for (const item of measured) {
    const host = hostOf(item.url);
    log(item.ok ? `测速：${host} ${(item.bps / 1024 / 1024).toFixed(2)} MB/s` : `测速：${host} 不可用（${item.error}）`);
  }
  return measured
    .slice()
    .sort((a, b) => Number(b.ok) - Number(a.ok) || b.bps - a.bps || a.index - b.index)
    .map((item) => item.url);
}

/**
 * 从单个地址流式下载到 dest，边下边算 sha256，校验字节数和 sha256。
 * 任何失败都会立刻删掉 dest，并抛带中文人话的 Error。
 */
async function downloadOnce(url, dest, { expectedBytes, expectedSha256, remainingMs, idleMs, totalMs, onProgress, fetchImpl }) {
  if (remainingMs <= 0) {
    throw new Error(`下载超时（超过 ${durationText(totalMs)}），已经停下了`);
  }
  const controller = new AbortController();
  let reason = "";
  let idle = null;
  let written = 0;
  let out = null;
  const hash = createHash("sha256");

  const totalTimer = setTimeout(() => {
    reason = `下载超时（超过 ${durationText(totalMs)}），已经停下了`;
    controller.abort();
  }, remainingMs);

  const armIdle = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      reason = `下载卡住了（${durationText(idleMs)}没有新数据），已经停下了`;
      controller.abort();
    }, idleMs);
  };

  try {
    armIdle();
    const response = await fetchImpl(url, { redirect: "follow", signal: controller.signal });
    if (!response.ok) {
      throw new Error(`下载返回 HTTP ${response.status}`);
    }
    if (!response.body) {
      throw new Error("下载没有给出数据流");
    }
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > expectedBytes) {
      throw new Error(`安装包比清单里记的大（服务器说有 ${declared} 字节，清单是 ${expectedBytes} 字节），不装。`);
    }

    mkdirSync(dirname(dest), { recursive: true });
    out = createWriteStream(dest);
    let writeError = null;
    out.on("error", (error) => {
      writeError = error;
    });

    const reader = response.body.getReader();
    armIdle();
    for (;;) {
      if (writeError) throw writeError;
      const { done, value } = await reader.read();
      if (done) break;
      written += value.length;
      if (written > expectedBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`安装包比清单里记的大（已经下了 ${written} 字节，清单是 ${expectedBytes} 字节），不装。`);
      }
      hash.update(value);
      if (!out.write(value)) {
        await waitForDrain(out, idleMs);
      }
      if (writeError) throw writeError;
      onProgress?.({ received: written, total: expectedBytes });
      armIdle();
    }

    await new Promise((resolve, reject) => {
      out.once("error", reject);
      out.end((error) => (error ? reject(error) : resolve()));
    });
    out = null;

    if (written !== expectedBytes) {
      rmSync(dest, { force: true });
      throw new Error(`安装包大小不对（下了 ${written} 字节，清单是 ${expectedBytes} 字节），不装。`);
    }
    const digest = hash.digest("hex");
    if (digest !== expectedSha256) {
      rmSync(dest, { force: true });
      throw new Error(`安装包的校验值对不上（${digest}），不装。可能是版本变了，或者下载被换过。`);
    }
    return { url, bytes: written, sha256: digest };
  } catch (error) {
    controller.abort();
    if (out) {
      out.destroy();
      out = null;
    }
    rmSync(dest, { force: true });
    if (reason) throw new Error(reason);
    const message = error && error.message ? error.message : String(error);
    if (
      message.includes("比清单里记的大") ||
      message.includes("大小不对") ||
      message.includes("校验值对不上") ||
      message.includes("下载超时") ||
      message.includes("下载卡住了")
    ) {
      throw new Error(message);
    }
    throw new Error(`下载失败：${message}`);
  } finally {
    clearTimeout(totalTimer);
    if (idle) clearTimeout(idle);
  }
}

/**
 * 多源下载并校验。
 * @param {{
 *   urls: string[],
 *   dest: string,
 *   expectedBytes: number,
 *   expectedSha256: string,
 *   onProgress?: (p: { received: number, total: number }) => void,
 *   log?: (message: string) => void,
 *   totalTimeoutMs?: number,
 *   idleTimeoutMs?: number,
 *   speedtestTimeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} options
 * @returns {Promise<{ url: string, bytes: number, sha256: string }>}
 */
export async function downloadWithMirrors({
  urls,
  dest,
  expectedBytes,
  expectedSha256,
  onProgress,
  log = () => {},
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  speedtestTimeoutMs = DEFAULT_SPEEDTEST_TIMEOUT_MS,
  fetchImpl = fetch,
}) {
  const candidates = (Array.isArray(urls) ? urls : []).filter((u) => typeof u === "string" && u.length > 0);
  if (candidates.length === 0) {
    throw new Error("清单里没有可用的下载地址");
  }
  const deadline = Date.now() + totalTimeoutMs;
  const ordered = await rankUrls(candidates, {
    fetchImpl,
    speedtestTimeoutMs: Math.min(speedtestTimeoutMs, Math.max(500, totalTimeoutMs)),
    log,
  });

  let lastError = null;
  for (let i = 0; i < ordered.length; i += 1) {
    const url = ordered[i];
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`下载超时（超过 ${durationText(totalTimeoutMs)}），已经停下了`);
    }
    log(`正在从 ${hostOf(url)} 下载（${i + 1}/${ordered.length}）`);
    try {
      const result = await downloadOnce(url, dest, {
        expectedBytes,
        expectedSha256,
        remainingMs,
        idleMs: idleTimeoutMs,
        totalMs: totalTimeoutMs,
        onProgress,
        fetchImpl,
      });
      log(`下载并校验完成：${result.bytes} 字节（来源：${hostOf(url)}）`);
      return result;
    } catch (error) {
      lastError = error;
      log(`从 ${hostOf(url)} 下载失败：${error.message}`);
      // 总超时已经到了就不必再换下一个源
      if (Date.now() >= deadline) break;
    }
  }
  throw lastError || new Error("所有下载地址都失败了，请检查网络后重试。");
}
