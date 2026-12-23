import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonChild, ByteRing, appendLimited } from "../engine/debug-session.mjs";
import { groupAlive, makeTempDir, pidAlive, resolvePython, sleep, waitUntil } from "./lib/debug-test-env.mjs";

const FIXTURE = `
import json, os, subprocess, time
def send(m):
    os.write(3, (json.dumps(m) + "\\n").encode())
send({"kind": "ready"})
buf = b""
while True:
    b = os.read(0, 65536)
    if not b:
        break
    buf += b
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        req = json.loads(line.decode())
        a = req.get("action")
        if a == "bigline":
            os.write(3, b'{"kind":"event","pad":"' + b"x" * 200000 + b'"}\\n')
            send({"kind": "result", "id": req["requestId"], "ok": True, "result": {"after": "big"}})
        elif a == "flood":
            os.write(1, b"F" * 300000)
            os.write(2, b"E" * 150000)
            send({"kind": "result", "id": req["requestId"], "ok": True, "result": {"flooded": True}})
        elif a == "sleep":
            time.sleep(float(req.get("secs", 1)))
            send({"kind": "result", "id": req["requestId"], "ok": True, "result": {"slept": True}})
        elif a == "spawnchild":
            p = subprocess.Popen(["sleep", "30"])
            send({"kind": "result", "id": req["requestId"], "ok": True, "result": {"grandPid": p.pid}})
        elif a == "exitnow":
            send({"kind": "result", "id": req["requestId"], "ok": True, "result": {"bye": True}})
            os._exit(0)
        else:
            send({"kind": "result", "id": req["requestId"], "ok": True, "result": {"action": a, "seenRequestId": req["requestId"], "toolId": req.get("id")}})
`;

async function startChild(options = {}) {
  const dir = makeTempDir("zc-jsonchild-");
  const script = join(dir, "child.py");
  writeFileSync(script, FIXTURE);
  const child = new JsonChild(resolvePython(), ["-I", "-B", script], {
    cwd: dir,
    env: process.env,
    controlFd: 3,
    maxLineBytes: 64 * 1024,
    ...options,
  });
  await child.waitEvent("ready", () => true, 10_000);
  return { child, dir };
}

test("ByteRing 与 appendLimited 按字节有界并累计丢弃", () => {
  const ring = new ByteRing(1024);
  ring.push("a".repeat(2000));
  assert.equal(Buffer.byteLength(ring.text()), 1024);
  assert.equal(ring.dropped, 2000 - 1024);
  const taken = ring.take();
  assert.equal(Buffer.byteLength(taken.text), 1024);
  assert.equal(taken.droppedBytes, 2000 - 1024);
  assert.equal(ring.take().text, "");
  assert.ok(Buffer.byteLength(appendLimited("中".repeat(100), "国".repeat(100), 64)) <= 64 + 3);
});

test("requestId/action 不能被工具参数覆盖；id 参数与协议 id 分离", async () => {
  const { child } = await startChild();
  try {
    const res = await child.call("ping", { requestId: 999999, action: "fake", id: "bp-id-7" });
    assert.equal(res.action, "ping");
    assert.equal(res.seenRequestId, 1);
    assert.equal(res.toolId, "bp-id-7");
  } finally {
    await child.close();
  }
});

test("单次 call 超时只拒该调用，不杀进程组；超大行丢弃后也不杀会话", async () => {
  const { child } = await startChild();
  try {
    const pgid = child.pgid;
    await assert.rejects(child.call("sleep", { secs: 0.8 }, 100), /超过.*秒/);
    assert.equal(child.closed, false);
    assert.equal(groupAlive(pgid), true, "超时后进程组仍在运行，未杀会话");

    await assert.rejects(child.call("bigline", {}, 5000), /超过.*字节|已丢弃/);
    assert.equal(child.closed, false);
    assert.equal(groupAlive(pgid), true, "超大行后进程组仍存活");
    // 等 sleep 自然完成后发新命令：会话完全可用，证明没有被超大行/超时杀掉。
    await sleep(850);
    const pong = await child.call("ping", {}, 5000);
    assert.equal(pong.action, "ping");
  } finally {
    await child.close();
  }
});

test("stdout/stderr 有界缓冲 + readOutput 增量清空并报告丢弃", async () => {
  const { child } = await startChild();
  try {
    await child.call("flood");
    const first = await child.readOutput();
    assert.ok(Buffer.byteLength(first.stdout) <= 64 * 1024, `stdout 超界：${first.stdout.length}`);
    assert.ok(Buffer.byteLength(first.stderr) <= 64 * 1024, `stderr 超界：${first.stderr.length}`);
    assert.equal(first.truncated, true);
    assert.ok(first.droppedStdoutBytes > 200_000, `droppedStdoutBytes=${first.droppedStdoutBytes}`);
    assert.ok(first.droppedStderrBytes > 80_000);
    const second = await child.readOutput();
    assert.equal(second.stdout, "");
    assert.equal(second.truncated, false);
    assert.equal(child.closed, false);
  } finally {
    await child.close();
  }
});

test("waitEvent 超时会移除 waiter，不吞后续同名事件", async () => {
  const { child } = await startChild();
  try {
    await assert.rejects(child.waitEvent("never", () => true, 50), /超过/);
    assert.equal(child.waiters.length, 0, "超时 waiter 必须移出数组");
    child.pushEvent({ kind: "never", value: 42 });
    const got = await child.waitEvent("never", () => true, 1000);
    assert.equal(got.value, 42);
  } finally {
    await child.close();
  }
});

test("leader 退出后 close() 仍杀整个进程组（孙进程 sleep 不留活口）", async () => {
  const { child } = await startChild();
  const pgid = child.pgid;
  const spawned = await child.call("spawnchild");
  assert.ok(pidAlive(spawned.grandPid), "孙进程已在跑");
  // 组长先退出（os._exit），组里孙进程仍在同一 pgid。
  child.child.stdin.write(`${JSON.stringify({ requestId: 999, action: "exitnow" })}\n`);
  await waitUntil(() => child.exited, 5000, "leader 退出");
  // 组长刚退出时孙进程要么已被退出兜底收掉，要么还在；无论哪种 close() 后整组必须消失。
  await child.close();
  await child.close();
  await waitUntil(() => !groupAlive(pgid), 8000, "进程组完全消失");
  await waitUntil(() => !pidAlive(spawned.grandPid), 8000, "孙进程消失或只剩僵尸被回收");
});

test("closeSync 返回前同步向进程组发 SIGKILL；整组随后有界回收（发信号不等事件循环）", async () => {
  const { child } = await startChild();
  const pgid = child.pgid;
  assert.equal(groupAlive(pgid), true);
  const originalKill = process.kill;
  const groupKills = [];
  let returned = false;
  process.kill = (pid, signal) => {
    if (pid === -pgid && (signal === "SIGKILL" || signal === 9)) {
      groupKills.push(returned ? "after-return" : "before-return");
    }
    return originalKill.call(process, pid, signal);
  };
  try {
    child.closeSync();
    returned = true;
  } finally {
    process.kill = originalKill;
  }
  assert.deepEqual(groupKills, ["before-return"], "closeSync 必须在返回前向整个进程组发 SIGKILL");
  assert.equal(child.closeStarted, true);
  assert.equal(child.closed, true);
  // kill 返回只保证信号已发出；内核退出和父进程 waitpid 回收不由同一同步 tick 保证。
  await waitUntil(() => !groupAlive(pgid), 5000, "closeSync 后进程组完全消失");
});
