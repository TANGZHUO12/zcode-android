// 多源下载与校验（1.6.7）。
//
// 规则：
//   - urls 逐个试：多个源时先并发取一小段测速挑快的；失败或太慢换下一个。
//   - 同一组源只测一次速（1.7.0，外置 R）：一个工具要下几十上百个包时（外置 R 有 88 个包），
//     第一包测过、把「host 的先后顺序」记在本次安装的 cache 里，后面的包直接用；换源的兜底照旧，
//     不依赖测速结果（源中途变慢/挂了，照样会按顺序换到下一个）。不传 cache 时和以前一样，每个包都测。
//   - 流式边下边算 sha256、边计字节，超过 expectedBytes 立刻中止。
//   - 总时限默认 600,000 ms（10 分钟），30,000 ms 没有新字节算卡死。
//   - 下完核对字节数和 sha256，不符立刻删包；任何来源都一样校验。
//   - 返回实际用了哪个地址：{ url, bytes, sha256 }。
//   - 出错一律抛带中文人话的 Error（回给设置页的那几句用 t() 取，engine/i18n：设置页经 cli/http.mjs 进来时按界面语言）。
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { t } from "../i18n/index.mjs";

export const DEFAULT_TOTAL_TIMEOUT_MS = 600_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_SPEEDTEST_TIMEOUT_MS = 5_000;
// 测速探针取多大一段。2026-12-18 从 128 KB 加到 512 KB：128 KB 的探针噪声太大——pad 上同一个工具（ImageMagick，111 个包）
// 装两次，一次 22 秒、一次 231 秒：慢的那次把 0.2 MB/s 的源排到了最前，后面的包全从它那下。探针大了，慢的源在测速里就露出来了。
const SPEEDTEST_PROBE_BYTES = 512 * 1024;
// 装的过程中再看一眼：某个源整包下载的平均速度不到这个数、又不到测速最快那家的 15%，后面的包就不再先用它（noteThroughput）。
// 测速只是开头一小段，有的源开头快、后面慢（真机上 pad 量到阿里云 0.3 MB/s、清华 3 MB/s，测速却可能把阿里云排前面）。
const SLOW_SOURCE_BPS = 300 * 1024;
// 比这小的包不拿来判断一个源快不快：延迟占大头，算出来的速度不作数。
const SLOW_SOURCE_MIN_BYTES = 256 * 1024;

function durationText(ms) {
  return ms >= 1_000 ? t("cli.seconds", { n: Math.round(ms / 1_000) }) : t("cli.millis", { ms });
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
      () => reject(new Error(t("cli.writeStalled", { duration: durationText(limitMs) }))),
      limitMs,
    );
    const done = (error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    out.once("drain", () => done());
    out.once("error", done);
    out.once("close", () => done(new Error(t("cli.writeStreamClosed"))));
  });
}

/**
 * 对多个下载地址并发取一小段测速，按「可用优先、速度从快到慢、原序兜底」排序。
 * 只有一个地址时跳过测速直接返回。
 */
export async function rankUrls(urls, { fetchImpl = fetch, speedtestTimeoutMs = DEFAULT_SPEEDTEST_TIMEOUT_MS, log = () => {}, cache = null } = {}) {
  if (urls.length <= 1) return urls.slice();
  // 同一组源（host 序列一样）测过一次就不再测：按上次排好的 host 顺序排这一组的地址，换源的兜底不依赖它。
  const cacheKey = [...new Set(urls.map(hostOf))].sort().join("\u0000");  // 和顺序无关：同一组 host 就是一个 key
  // 这一次安装里已经露出来慢的源（noteThroughput 记的）：排在最后，别的源都失败了才轮到它。
  const demoted = cache && cache.slowHosts instanceof Set ? cache.slowHosts : null;
  const demoteKey = (url) => (demoted && demoted.has(hostOf(url)) ? 1 : 0);
  if (cache && cache.has(cacheKey)) {
    const preferred = cache.get(cacheKey);
    log(`测速：这组源测过了，沿用上次的顺序（${preferred.join(" > ")}）`);
    const orderOf = (url) => {
      const at = preferred.indexOf(hostOf(url));
      return at < 0 ? Number.MAX_SAFE_INTEGER : at;
    };
    return urls.slice().sort((a, b) => demoteKey(a) - demoteKey(b) || orderOf(a) - orderOf(b));
  }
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
  const ordered = measured
    .slice()
    .sort((a, b) => demoteKey(a.url) - demoteKey(b.url) || Number(b.ok) - Number(a.ok) || b.bps - a.bps || a.index - b.index)
    .map((item) => item.url);
  if (cache) {
    cache.set(cacheKey, ordered.map(hostOf));
    // 这一组里测出来的最快速度：后面按整包下载的速度判断谁慢时拿它当参照。
    cache.bestBps = Math.max(cache.bestBps || 0, ...measured.filter((item) => item.ok).map((item) => item.bps));
  }
  return ordered;
}

/**
 * 一个包从 [host] 下完了，按整包的平均速度看这个源慢不慢：慢就记到这一次安装的缓存里（cache.slowHosts），
 * 后面同一组源的包不再先用它（rankUrls 把它排到最后）。返回这次是不是把它记成了慢的。
 * 只看 256 KB 以上的包；慢的标准是「不到 300 KB/s，而且不到测速最快那家的 15%」——测速只是开头一小段，
 * 真机上量到过开头快、整包慢的源（2026-12-18，pad）。
 */
export function noteThroughput(cache, host, bytes, seconds, log = () => {}) {
  if (!cache || typeof host !== "string" || !(bytes >= SLOW_SOURCE_MIN_BYTES) || !(seconds > 0)) return false;
  const bps = bytes / seconds;
  if (bps >= SLOW_SOURCE_BPS) return false;
  const best = cache.bestBps || 0;
  if (best > 0 && bps >= best * 0.15) return false;
  if (!(cache.slowHosts instanceof Set)) cache.slowHosts = new Set();
  if (cache.slowHosts.has(host)) return true;
  cache.slowHosts.add(host);
  log(`测速：${host} 整包下载只有 ${(bps / 1024 / 1024).toFixed(2)} MB/s，后面的包不再先用它`);
  return true;
}

/**
 * 包本身不对（比清单里记的大、大小不对、校验值对不上）的错误。做个记号：downloadOnce 最外面那个 catch 看记号，
 * 不去看报错里有没有哪几个词——那几个词换成英文就对不上了。
 */
function packageProblem(message) {
  return Object.assign(new Error(message), { packageProblem: true });
}

/**
 * 从单个地址流式下载到 dest，边下边算 sha256，校验字节数和 sha256。
 * 任何失败都会立刻删掉 dest，并抛带中文人话的 Error。
 */
async function downloadOnce(url, dest, { expectedBytes, expectedSha256, remainingMs, idleMs, totalMs, onProgress, fetchImpl }) {
  if (remainingMs <= 0) {
    throw new Error(t("cli.downloadTimeout", { duration: durationText(totalMs) }));
  }
  const controller = new AbortController();
  let reason = "";
  let idle = null;
  let written = 0;
  let out = null;
  const hash = createHash("sha256");

  const totalTimer = setTimeout(() => {
    reason = t("cli.downloadTimeout", { duration: durationText(totalMs) });
    controller.abort();
  }, remainingMs);

  const armIdle = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      reason = t("cli.downloadStalled", { duration: durationText(idleMs) });
      controller.abort();
    }, idleMs);
  };

  try {
    armIdle();
    const response = await fetchImpl(url, { redirect: "follow", signal: controller.signal });
    if (!response.ok) {
      throw new Error(t("cli.downloadHttpStatus", { status: response.status }));
    }
    if (!response.body) {
      throw new Error(t("cli.downloadNoBody"));
    }
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > expectedBytes) {
      throw packageProblem(t("cli.tooLargeDeclared", { declared, expected: expectedBytes }));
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
        throw packageProblem(t("cli.tooLargeReceived", { received: written, expected: expectedBytes }));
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
      throw packageProblem(t("cli.sizeMismatch", { received: written, expected: expectedBytes }));
    }
    const digest = hash.digest("hex");
    if (digest !== expectedSha256) {
      rmSync(dest, { force: true });
      throw packageProblem(t("cli.checksumMismatch", { digest }));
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
    // 包本身不对的那几种（见 packageProblem）原因已经说清楚了，原样往上抛；别的（网络、写盘）再包一层「下载失败：」。
    if (error && error.packageProblem) throw new Error(message);
    throw new Error(t("cli.downloadFailed", { error: message }));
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
 *   speedtestCache?: Map<string, string[]> | null,   同一组源测过就复用（见 rankUrls）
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
  speedtestCache = null,
}) {
  const candidates = (Array.isArray(urls) ? urls : []).filter((u) => typeof u === "string" && u.length > 0);
  if (candidates.length === 0) {
    throw new Error(t("cli.noUrls"));
  }
  const deadline = Date.now() + totalTimeoutMs;
  const ordered = await rankUrls(candidates, {
    fetchImpl,
    speedtestTimeoutMs: Math.min(speedtestTimeoutMs, Math.max(500, totalTimeoutMs)),
    log,
    cache: speedtestCache,
  });

  let lastError = null;
  for (let i = 0; i < ordered.length; i += 1) {
    const url = ordered[i];
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(t("cli.downloadTimeout", { duration: durationText(totalTimeoutMs) }));
    }
    log(`正在从 ${hostOf(url)} 下载（${i + 1}/${ordered.length}）`);
    const startedAt = Date.now();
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
      // 这个包从这个源下得慢：记下来，后面的包不再先用它（noteThroughput）。
      noteThroughput(speedtestCache, hostOf(url), result.bytes, (Date.now() - startedAt) / 1000, log);
      return result;
    } catch (error) {
      lastError = error;
      log(`从 ${hostOf(url)} 下载失败：${error.message}`);
      // 总超时已经到了就不必再换下一个源
      if (Date.now() >= deadline) break;
    }
  }
  throw lastError || new Error(t("cli.allSourcesFailed"));
}
