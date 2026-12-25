// /proc/<pid>/status 解析与本进程「不可 dump」判定（bootstrap、Worker、broker 与单测共享）。
// 判定规则是纯函数；文件末尾的 readSelfProcStatus 只在被调用时做只读 syscall。
import fs from "node:fs";

export function parseProcStatusFields(text) {
  if (typeof text !== "string") return { dumpable: null, rssKb: null };
  const dm = /^Dumpable:\s*(\d+)/m.exec(text);
  const rm = /^VmRSS:\s*(\d+)\s*kB/m.exec(text);
  const dumpable = dm ? Number(dm[1]) : null;
  const rss = rm ? Number(rm[1]) : NaN;
  return {
    dumpable: dm && Number.isSafeInteger(dumpable) ? dumpable : null,
    rssKb: rm && Number.isSafeInteger(rss) && rss >= 0 ? rss : null,
  };
}

/**
 * 判定本进程是否不可 dump：0 = 不可 dump，1 = 可 dump，null = 定不了。bootstrap 自验与 Worker 看门狗共用。
 *
 * ① /proc/self/status 里有 Dumpable 行时直接用，它是实时值。
 * ② 多数安卓内核不输出这一行（2026-12-25 小米 Pad 的 android14-6.1 实测为 0 行），改看 /proc 文件属主：
 *    内核对不可 dump 的进程把 /proc/<pid>/ 下文件的属主记成 root，可 dump 时记进程的 euid（proc(5)）。
 *    属主是这个文件第一次被访问时定下的，之后不保证刷新，所以只拿本线程自己的 /proc/thread-self/status 来看，
 *    不用 /proc/<pid>/status 这种可能在进程刚 exec、加固库还没跑时就被别的进程访问过的文件。
 * ③ 进程自己就是 root，或属主既不是 root 也不是自己：定不了，返回 null，调用方按失败处理。
 */
export function resolveSelfDumpable({ statusText, ownerUid, selfEuid } = {}) {
  const { dumpable } = parseProcStatusFields(typeof statusText === "string" ? statusText : "");
  if (dumpable !== null) return dumpable;
  if (!Number.isSafeInteger(ownerUid) || !Number.isSafeInteger(selfEuid) || selfEuid <= 0) return null;
  if (ownerUid === 0) return 0;
  if (ownerUid === selfEuid) return 1;
  return null;
}

function readProcStatusText(path) {
  let fd = null;
  try {
    fd = fs.openSync(path, fs.constants.O_RDONLY);
    const buf = Buffer.alloc(16384);
    let total = 0;
    while (total < buf.length) {
      const n = fs.readSync(fd, buf, total, buf.length - total, null);
      if (n <= 0) break;
      total += n;
    }
    return buf.toString("utf8", 0, total);
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* 忽略 */ } }
  }
}

const SELF_STATUS_PATH = "/proc/self/status";
// 看属主只用本线程自己的 status；个别老内核没有 thread-self 时退回 /proc/self/status。
const SELF_STATUS_OWNER_PATHS = ["/proc/thread-self/status", SELF_STATUS_PATH];

/**
 * 读本进程的 RSS 与「不可 dump」判定。返回 { linuxLike, rssKb, dumpable, detail }。
 * 非 Linux/Android 为 { linuxLike: false, rssKb: null, dumpable: null }；detail 供失败时写进 stderr。
 */
export function readSelfProcStatus() {
  if (process.platform !== "linux" && process.platform !== "android") {
    return { linuxLike: false, rssKb: null, dumpable: null, detail: "not-linux" };
  }
  const statusText = readProcStatusText(SELF_STATUS_PATH);
  const fields = parseProcStatusFields(statusText || "");
  let dumpable = fields.dumpable;
  let detail = `statusLine=${dumpable === null ? "absent" : dumpable}`;
  if (dumpable === null) {
    let ownerUid = null;
    for (const path of SELF_STATUS_OWNER_PATHS) {
      try { ownerUid = fs.statSync(path).uid; break; } catch { /* 换下一个 */ }
    }
    let selfEuid = null;
    try { selfEuid = typeof process.geteuid === "function" ? process.geteuid() : null; } catch { selfEuid = null; }
    dumpable = resolveSelfDumpable({ statusText, ownerUid, selfEuid });
    detail += ` ownerUid=${ownerUid === null ? "unknown" : ownerUid} euid=${selfEuid === null ? "unknown" : selfEuid}`;
  }
  return { linuxLike: true, rssKb: fields.rssKb, dumpable, detail };
}
