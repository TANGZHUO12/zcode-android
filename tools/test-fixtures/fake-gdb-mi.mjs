#!/usr/bin/env node
// 离线测试用的假 GDB/MI2 子进程（不碰真机、不需要真的 GDB）。
// 由 test-gdb.mjs 生成的 libzcgdb.so 包装脚本 exec 起来；argv 就是引擎实际传给 libzcgdb.so 的参数，
// stdout 按 MI2 记录回应，收到的每条命令追加到 stateDir/commands.jsonl 供测试核对。
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const stateDir = process.env.FAKE_GDB_STATE_DIR;
if (!stateDir) process.exit(2);

const commandsFile = join(stateDir, "commands.jsonl");
const pidsFile = join(stateDir, "pids.log");
const childFile = join(stateDir, "child.pid");
appendFileSync(pidsFile, `${process.pid}\n`);

let breakpoints = new Map();
let nextBreakpoint = 1;
let continueCount = 0;
let execArgsRaw = "";
let cwd = "/";
let childSpawned = false;
let symbolsCleared = false;
let runnerMainBreakpoint = false;
let autoLoadSafePath = "/nonexistent";
let autoLoadThreadDb = false;
let threadDbSearchPath = null;

const send = (line) => process.stdout.write(`${line}\n`);
const logCommand = (pid, raw, extra = {}) => appendFileSync(commandsFile, `${JSON.stringify({ pid, raw, ...extra })}\n`);
const cString = (value) => {
  let out = "";
  for (const ch of String(value)) {
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else out += ch;
  }
  return `"${out}"`;
};
const unquote = (text) => {
  if (!text) return "";
  const match = /^"((?:\\.|[^"\\])*)"/.exec(text);
  if (!match) return text;
  return match[1].replace(/\\(.)/g, (_, ch) => (ch === "n" ? "\n" : ch === "t" ? "\t" : ch));
};

createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const parsed = /^(\d+)([\s\S]*)$/.exec(trimmed);
  const token = parsed ? parsed[1] : "";
  const command = parsed ? parsed[2] : trimmed;
  logCommand(process.pid, command, { token });
  const reply = (text) => send(`${token}${text}`);
  const done = (extra = "") => reply(`^done${extra}`);
  const error = (msg) => reply(`^error,msg=${cString(msg)}`);
  const stop = (fields) => send(`*stopped,${fields}`);

  if (command.startsWith("-gdb-set auto-load ")) {
    if (command.startsWith("-gdb-set auto-load safe-path ")) {
      const path = command.slice("-gdb-set auto-load safe-path ".length).trim();
      if (!path.startsWith("/") || path === "/") {
        error("invalid auto-load safe-path");
        return;
      }
      autoLoadSafePath = path;
      done();
      return;
    }
    if (command === "-gdb-set auto-load libthread-db on") {
      if (autoLoadSafePath === "/nonexistent") {
        error("libthread-db auto-load blocked by auto-load safe-path");
        return;
      }
      autoLoadThreadDb = true;
      done();
      return;
    }
    error("forbidden auto-load setting");
    return;
  }
  if (command.startsWith("-gdb-set libthread-db-search-path ")) {
    if (!autoLoadThreadDb) {
      error("libthread-db-search-path set before auto-load libthread-db on");
      return;
    }
    threadDbSearchPath = command.slice("-gdb-set libthread-db-search-path ".length).trim();
    done();
    return;
  }
  if (command.startsWith("-gdb-set ")) {
    done();
    return;
  }
  if (command.startsWith("-file-exec-file ")) {
    done();
    return;
  }
  if (command === '-interpreter-exec console "symbol-file"') {
    symbolsCleared = true;
    done();
    return;
  }
  if (command === '-interpreter-exec console "unset environment"') {
    done();
    return;
  }
  if (command.startsWith("-environment-cd ")) {
    cwd = unquote(command.slice("-environment-cd ".length));
    done();
    return;
  }
  if (command.startsWith("-exec-arguments ")) {
    execArgsRaw = command.slice("-exec-arguments ".length);
    if (execArgsRaw.includes("gdb-slow-start")) {
      // 模拟启动途中卡住（给 close/超时测试留一个真实的、还没停下来的 GDB 进程）。
      setTimeout(() => done(), 1500);
      return;
    }
    done();
    return;
  }
  if (command === '-interpreter-exec console "starti"') {
    if (execArgsRaw.includes("spawn-child") && !childSpawned) {
      childSpawned = true;
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
      child.unref();
      writeFileSync(childFile, `${child.pid}\n`);
      send(`=thread-group-started,id="i1",pid="${child.pid}"`);
    }
    done();
    send('~"Temporary breakpoint 1 at 0x7f0000000000\\n"');
    stop('reason="signal-received",signal-name="SIGTRAP",frame={level="0",addr="0x7f0000000000",func="_start",file="?",line="?"}');
    return;
  }
  if (command.startsWith("-break-insert ")) {
    const number = nextBreakpoint;
    nextBreakpoint += 1;
    if (/"main"/.test(command) && !symbolsCleared) runnerMainBreakpoint = true;
    breakpoints.set(number, command);
    done(`,bkpt={number="${number}",type="breakpoint",disp="keep",enabled="y",addr="0x7f0000001111",func="main",file="src/main.c",fullname=${cString(join(cwd, "src/main.c"))},line="12"}`);
    return;
  }
  if (command.startsWith("-break-delete ")) {
    const number = Number(command.slice("-break-delete ".length).trim());
    if (!Number.isInteger(number) || !breakpoints.has(number)) {
      error("No breakpoint number in range");
      return;
    }
    breakpoints.delete(number);
    done();
    return;
  }
  if (command === "-exec-continue") {
    if (execArgsRaw.includes("gdb-hang")) {
      reply("^running");
      return;
    }
    if (execArgsRaw.includes("gdb-slow")) {
      reply("^running");
      send('~"target: slow\\n"');
      setTimeout(() => {
        send('*stopped,reason="exited-normally"');
      }, 400);
      return;
    }
    if (execArgsRaw.includes("gdb-exit")) {
      reply("^running");
      send('*stopped,reason="exited",exit-code="07"');
      return;
    }
    continueCount += 1;
    reply("^running");
    send('~"target: hello\\n"');
    if (breakpoints.size > 0 && continueCount === 1) {
      const first = [...breakpoints.keys()][0];
      if (runnerMainBreakpoint) {
        // 模拟真机里 runner 自己的 main 截胡：没丢掉 libzcrun.so 符号时会停在这里，而不是目标 .so 的 main。
        stop(`reason="breakpoint-hit",bkptno="${first}",frame={level="0",addr="0x7f0000001000",func="main",file="run.c",fullname=${cString(join(cwd, "run.c"))},line="40"}`);
      } else {
        stop(`reason="breakpoint-hit",bkptno="${first}",frame={level="0",addr="0x7f0000001234",func="main",file="src/main.c",fullname=${cString(join(cwd, "src/main.c"))},line="12"}`);
      }
    } else {
      send('*stopped,reason="exited-normally"');
    }
    return;
  }
  if (command === "-exec-step" || command === "-exec-next" || command === "-exec-finish") {
    reply("^running");
    const reason = command === "-exec-finish" ? "function-finished" : "end-stepping-range";
    const line = command === "-exec-finish" ? 20 : 13;
    stop(`reason="${reason}",frame={level="0",addr="0x7f0000001238",func="main",file="src/main.c",fullname=${cString(join(cwd, "src/main.c"))},line="${line}"}`);
    return;
  }
  if (command === "-stack-list-frames") {
    done(`,stack=[frame={level="0",addr="0x7f0000001234",func="main",file="src/main.c",fullname=${cString(join(cwd, "src/main.c"))},line="12"},frame={level="1",addr="0x7f0000001000",func="_start",file="?",line="?"}]`);
    return;
  }
  if (command === "-stack-list-locals --simple-values") {
    done(',locals=[{name="x",type="int",value="42"},{name="name",type="char *",value="0x7f0000004567 \\"hi\\""}]');
    return;
  }
  if (command.startsWith("-data-evaluate-expression ")) {
    const expression = unquote(command.slice("-data-evaluate-expression ".length));
    if (expression.includes("missing")) {
      error("No symbol \"missing\" in current context.");
      return;
    }
    const value = expression.trim() === "&x" ? "0x7f0000008888" : "3";
    done(`,value=${cString(value)}`);
    return;
  }
  if (command.startsWith("-data-read-memory-bytes ")) {
    const [address, countText] = command.slice("-data-read-memory-bytes ".length).trim().split(/\s+/);
    const count = Number(countText) || 1;
    const hex = "deadbeefcafebabe".repeat(Math.ceil(count / 8)).slice(0, count * 2);
    done(`,memory=[{begin="${address}",offset="0x0",contents="${hex}"}]`);
    return;
  }
  error(`fake gdb: unknown command ${command.slice(0, 40)}`);
});

process.stdin.on("close", () => {
  process.exit(0);
});
