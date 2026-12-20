// 沙箱自检（只在诊断包里用）：在 App 自己的进程里逐个试「执行 pids 里那些程序」，把每一步的结果逐行写进
// files/logs/diag.log。用 Node 直接写文件（不用 shell 重定向），所以哪怕某个命令把整个进程杀掉，前面写下的都还在。
//
// 干什么用：手机上「App 自带的命令一跑就结束、没有任何输出」，只在 App 自己的进程里才复现（从电脑用 adb 走 run-as
// 是 adbd 的权限与过滤，看不出问题）。这里就在 App 进程里跑，一次把真相记全。
//
// 触发：files/run/private/diag.flag 存在时，引擎启动完成后跑一遍。控制文件在秘密目录里，模型读写都不许；
// 只能由电脑在诊断包上经 run-as 放入。不要再在模型可写的 files/ 根下认一个同名标记：否则模型写一份 JSON，
// 下次启动就会让不受文件护栏的引擎进程替它执行任意命令。
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const MAX_MS = 8000;

/** 跑一个程序，收下它的输出、退出码和「被什么信号杀掉」。 */
function run(file, args, env) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...result, stdout: out.slice(0, 2000), stderr: err.slice(0, 2000) });
    };
    let child;
    try {
      child = spawn(file, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ spawnError: String(error && error.message ? error.message : error) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ timedOut: true });
    }, MAX_MS);
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => finish({ spawnError: String(error && error.message ? error.message : error) }));
    child.on("close", (code, signal) => finish({ code, signal }));
  });
}

/** ELF 头里的关键信息：是静态可执行还是动态、是不是 PIE。 */
function elfInfo(path) {
  try {
    const buffer = readFileSync(path).subarray(0, 64);
    if (buffer[0] !== 0x7f || buffer.toString("ascii", 1, 4) !== "ELF") return "not elf";
    const type = buffer.readUInt16LE(16);
    const typeName = { 2: "EXEC(非 PIE 可执行)", 3: "DYN(PIE / 共享库)" }[type] || String(type);
    const interp = type === 3 ? "（可能带解释器）" : "";
    const bits = buffer[4] === 2 ? 64 : 32;
    return `ELF${bits} type=${typeName}${interp} machine=${buffer.readUInt16LE(18)}`;
  } catch (error) {
    return `读不到：${error && error.message ? error.message : error}`;
  }
}

function procStatus(key) {
  try {
    const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith(key));
    return line ? line.trim() : `${key} 没找到`;
  } catch (error) {
    return `读不到 /proc/self/status：${error && error.message ? error.message : error}`;
  }
}

export async function runDiagnostics({ engineDir, nodeBin }) {
  // files/logs/diag.log：引擎目录是 files/engine/<hash>，往上三层是 files。
  const filesDir = join(engineDir, "..", "..");
  const logPath = join(filesDir, "logs", "diag.log");
  const flagPath = join(filesDir, "run", "private", "diag.flag");
  if (!existsSync(flagPath)) return null;
  const binDir = join(filesDir, "bin");
  const write = (line) => {
    try {
      appendFileSync(logPath, line + "\n");
    } catch {}
  };

  write(`==== 沙箱自检 ${new Date().toISOString()} ====`);

  // files/run/private/diag.flag 里如果是 JSON 数组，就按顺序各跑一次，只记结果。这样改探针不用重编 APK：
  // 由电脑经 run-as 改这个文件、重启 App 就行；模型碰不到秘密目录。
  //   "一条 shell 命令"          → 用自带的 bash 跑一次 bash -c
  //   { "node": "一段 JS" }      → 用 node 启动器跑它。要照智能体的方式起 shell 时用这个（见 docs/02「三条铁律」的教训：
  //                                 智能体的命令是 `bash -c "source 快照; source 启动脚本; 命令"`，和随手起的 bash -c 不一样）。
  const custom = (() => {
    try {
      const text = readFileSync(flagPath, "utf8").trim();
      if (!text.startsWith("[")) return null;
      const list = JSON.parse(text);
      return Array.isArray(list) ? list : null;
    } catch {
      return null;
    }
  })();
  if (custom) {
    write(`PATH=${process.env.PATH} BASH_ENV=${process.env.BASH_ENV ?? "(未设)"}`);
    for (const item of custom) {
      if (item && typeof item === "object" && typeof item.node === "string") {
        const result = await run(nodeBin || join(filesDir, "bin", "node"), ["-e", item.node]);
        write(`$ node -e <${item.node.length} 字节>\n  ${JSON.stringify(result)}`);
        continue;
      }
      const command = typeof item === "string" ? item : String(item.command ?? "");
      const result = await run(join(filesDir, "bin", "bash"), ["-c", command]);
      write(`$ ${command}\n  ${JSON.stringify(result)}`);
    }
    write("==== 自检结束 ====");
    return logPath;
  }

  write(`pid=${process.pid} uid=${process.getuid?.()} ${procStatus("Seccomp:")} ${procStatus("NoNewPrivs:")} ${procStatus("CapEff:")}`);
  try {
    write(`selinux=${readFileSync("/proc/self/attr/current", "utf8").trim()}`);
  } catch (error) {
    write(`selinux 读不到：${error && error.message ? error.message : error}`);
  }
  write(`PATH=${process.env.PATH}`);
  write(`bin 目录里的程序：`);
  for (const name of ["bash", "busybox", "head", "cat", "true", "node", "rg"]) {
    const path = join(binDir, name);
    write(`  ${name} -> ${existsSync(path) ? "在" : "不在"}  ${elfInfo(path)}`);
  }

  const case_ = async (label, file, args, env) => {
    const result = await run(file, args, env);
    write(`[${label}] ${JSON.stringify(result)}`);
  };

  const bash = join(binDir, "bash");
  const busybox = join(binDir, "busybox");
  const head = join(binDir, "head");

  // 1. 只用 bash 内建的东西：应该成功。
  await case_("bash 内建 echo", bash, ["-c", "echo builtin-ok"]);
  // 2. bash 里用 PATH 找程序：找得到吗。
  await case_("bash command -v", bash, ["-c", "command -v node; command -v rg; command -v busybox; command -v head; command -v bash"]);
  // 3. 执行 busybox 的链接（head）——用户报的 Bad system call 就是这一条。
  await case_("执行 head（busybox 链接）", head, ["-n", "1", "/proc/version"]);
  // 4. 直接执行 busybox 本体（argv[0] 不是它自己的名字时它不认，所以先用 --help 看它怎么反应）。
  await case_("直接执行 busybox --help", busybox, ["--help"]);
  // 5. 直接执行 busybox 本体、跑 true。
  await case_("直接执行 busybox true", busybox, ["true"]);
  // 6. 通过 bash 执行 busybox。
  await case_("bash 里执行 busybox true", bash, ["-c", `"${busybox}" true`]);
  // 7. 同一条链路上能跑的对照：bash 自己。
  await case_("执行 bash -c echo", bash, ["-c", "echo from-bash"]);
  // 8. node（能跑的那个）和 rg。
  await case_("执行 node", nodeBin || join(binDir, "node"), ["-e", "console.log('node-ok', process.version)"]);
  await case_("执行 rg", join(binDir, "rg"), ["--version"]);
  // 9. 系统自带的 toybox（安卓规定 App 不能执行 /system/bin，应该是权限错误）。
  await case_("执行 /system/bin/toybox", "/system/bin/toybox", []);
  // 10. 换个方式起 busybox：让 bash 用 exec -a 把名字改成 busybox 再跑本体。
  await case_("bash exec -a busybox", bash, ["-c", `exec -a busybox "${busybox}" true`]);
  // 11. 带 sh 的解释器：busybox 当 sh 用时（它认 argv[0]）。
  await case_("bash 里用 busybox sh -c", bash, ["-c", `"${busybox}" sh -c 'echo busybox-sh-ok'`]);

  write("==== 自检结束 ====");
  return logPath;
}
