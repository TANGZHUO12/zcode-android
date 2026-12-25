// Runtime.getProperties 无协议 timeout：纯墙钟守卫（Worker 侧 1720ms，在 spec 要求的 1.5–2s 区间）。
// onTimeout 同步执行：Worker 在回调内先同步作废全部句柄、再尽力写 fatal 帧、然后立即 SIGKILL 本次进程组。
export const GET_PROPERTIES_TIMEOUT_MS = 1720;

export function runGetPropertiesGuarded(fetchPromise, {
  timeoutMs = GET_PROPERTIES_TIMEOUT_MS,
  onTimeout = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimer(() => {
      if (done) return;
      done = true;
      try { onTimeout(); } finally {
        reject(Object.assign(new Error(`Runtime.getProperties 超过 ${timeoutMs}ms 墙钟未返回`), { code: "getProperties_timeout" }));
      }
    }, timeoutMs);
    Promise.resolve(fetchPromise).then(
      (val) => {
        if (done) return;
        done = true;
        clearTimer(timer);
        resolve(val);
      },
      (err) => {
        if (done) return;
        done = true;
        clearTimer(timer);
        reject(err);
      },
    );
  });
}
