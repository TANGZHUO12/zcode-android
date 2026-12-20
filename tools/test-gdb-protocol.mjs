#!/usr/bin/env node
// 离线验证 GDB 服务的协议 / 目标校验 / 沙箱规则 / 登记 / MI 解析（不启动真 GDB，不碰真机）。
//
//   node tools/test-gdb-protocol.mjs
//
// 守住：
//   1. 工具表只有结构化动作；没有任意 GDB 命令 / shell / python / attach / dump / restore / compile / logging；
//   2. MI 引号 / C 字符串解析 / 记录解析；命令白名单拒绝 target remote / shell / python / source 命令；
//   3. 表达式禁函数调用 / 赋值 / $；断点位置只认函数名或 文件:行号，拒裸地址；
//   4. 目标必须在当前工作区、是普通 .so、拒软链 / .. / 工作区外；源文件同理；
//   5. 缺 ZCODE_GUARD_RULES / 规则不覆盖工作区 → 拒绝；目标环境固定 LD_LIBRARY_PATH=nativeDir，不带令牌、observe、PYTHON*、继承的 LD_*；
//   6. GDB 专用沙箱规则：逐行格式（和 tools/native/gdb-sandbox.c 一致）/ 覆盖 / 秘密目录 / 缺规则 fail-closed；
//   7. 数据目录解析（dataDirectory / gdb-home 标记）；
//   8. register 是 stdio 型（command + agent-server.mjs，无全局 URL/令牌）、所有 gdb 工具（含禁名）都 disallowTools、
//      旧的 http URL/令牌登记被清掉、坏配置不动；
//   9. write-rules helper 只能写 <appDir>/files/run 下规范路径。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GDB_BROKER_PORT_ENV,
  GDB_BROKER_TOKEN_ENV,
  GDB_FORBIDDEN_TOOL_NAMES,
  GDB_LIMITS,
  GDB_SANDBOX_RULES_ENV,
  GDB_SERVER_NAME,
  GDB_TOOLS,
  parseBreakLocation,
  truncateText,
  validateBreakInput,
  validateBreakpointIdInput,
  validateEmptyInput,
  validateExecutionInput,
  validateExpression,
  validateMemoryInput,
  validatePrintInput,
  validateRestartInput,
  validateSourceInput,
  validateStartInput,
} from "../engine/gdb/protocol.mjs";
import {
  ALLOWED_CONSOLE_COMMANDS,
  frameOf,
  isAllowedMiCommand,
  miArguments,
  miErrorText,
  miQuote,
  parseCStringAt,
  parseMiLine,
} from "../engine/gdb/mi.mjs";
import {
  buildGdbEnvironment,
  buildTargetEnvironment,
  gdbArguments,
  libthreadDbStartupCommands,
  resolveDataDirectory,
  resolveGuardRules,
  resolveWorkspace,
  resolveWorkspaceSourceFile,
  readSourceSlice,
  validateWorkspaceTarget,
} from "../engine/gdb/target.mjs";
import {
  buildGdbSandboxRules,
  formatGdbSandboxRules,
  GDB_SANDBOX_DEFAULT_FILE,
  GDB_SANDBOX_MAX_READ,
  GDB_SANDBOX_VERSION,
  loadGdbSandboxRulesFile,
  parseGdbSandboxRulesText,
  resolveGdbSandboxRules,
  validateGdbSandboxRules,
  validateGdbSandboxRulesText,
  writeGdbSandboxRulesFile,
} from "../engine/gdb/sandbox.mjs";
import { TOOL_NAMES as SERVER_TOOL_NAMES, TOOLS } from "../engine/gdb/server.mjs";
import {
  GDB_DISALLOWED_TOOL_NAMES,
  GDB_TOOL_NAMES,
  gdbAllToolNames,
  gdbDisallowedToolNames,
  registerGdbServer,
} from "../engine/gdb/register.mjs";
import { zcodeConfigPath } from "../engine/zcode-config.mjs";
import { writeGdbSandboxRulesForProcess } from "../engine/gdb/rules-writer.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "zcode-gdb-proto-")));
const engineDir = fileURLToPath(new URL("../engine/", import.meta.url));
const tests = [];
const test = (name, body) => tests.push({ name, body });
const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeLayout(name) {
  const base = join(root, name);
  const appDir = join(base, "app");
  const files = join(appDir, "files");
  const workspaceRoot = join(files, "home", ".zcode", "workspace");
  const ws = join(workspaceRoot, "ws-1");
  const nativeDir = join(base, "native");
  const gdbRoot = join(files, "gdb", "18.1");
  const dataDir = join(gdbRoot, "share", "gdb");
  for (const dir of [
    ws,
    join(ws, "src"),
    join(ws, "build"),
    nativeDir,
    dataDir,
    join(files, "run"),
    join(files, "logs"),
    join(files, "vault"),
    join(files, "cli-home"),
    join(appDir, "shared_prefs"),
    join(appDir, "databases"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(ws, "src", "main.c"), "int helper(int x) { return x + 1; }\n\nint main(void) {\n  int a = 41;\n  return helper(a);\n}\n");
  writeFileSync(join(ws, "build", "prog.so"), "not really elf\n");
  writeFileSync(join(ws, "build", "other.txt"), "nope\n");
  mkdirSync(join(ws, "dir.so"), { recursive: true });
  const outside = join(base, "outside.so");
  writeFileSync(outside, "outside\n");
  symlinkSync(join(ws, "build", "prog.so"), join(ws, "build", "link.so"));
  symlinkSync(join(base, "outside.so"), join(ws, "build", "outside-link.so"));
  symlinkSync(join(ws, "src", "main.c"), join(ws, "src", "link.c"));
  writeFileSync(join(nativeDir, "libzcgdb.so"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(nativeDir, "libzcgdb.so"), 0o755);
  writeFileSync(join(nativeDir, "libzcgdbfs.so"), "sandbox");
  writeFileSync(join(nativeDir, "libzcrun.so"), "runner");
  const guardRules = join(files, "run", "guard-rules.json");
  writeFileSync(guardRules, JSON.stringify({
    rw: [appDir],
    ro: ["/system"],
    protected: [join(appDir, "shared_prefs")],
    secret: [join(appDir, "shared_prefs")],
    log: join(files, "logs", "zcguard.log"),
  }));
  return { base, appDir, files, workspaceRoot, ws, nativeDir, gdbRoot, dataDir, outside, guardRules };
}

// ── 1. 工具表 ───────────────────────────────────────────────────────────────
test("工具表：只有结构化动作，没有任意 GDB / shell / python / attach / 写文件工具", () => {
  assert.deepEqual([...GDB_TOOLS], [...SERVER_TOOL_NAMES]);
  assert.deepEqual([...GDB_TOOL_NAMES], [...GDB_TOOLS]);
  assert.deepEqual(TOOLS.map((tool) => tool.name), [...GDB_TOOLS]);
  for (const name of GDB_TOOLS) {
    assert.ok(!/call|shell|python|attach|command|dump|restore|compile|logging|monitor|\bmi\b/i.test(name), `不该有这种工具：${name}`);
    assert.ok(!GDB_FORBIDDEN_TOOL_NAMES.includes(name), name);
  }
  for (const forbidden of ["gdb_call", "gdb_shell", "gdb_python", "gdb_attach", "gdb_target_remote", "gdb_dump", "gdb_restore", "gdb_compile", "gdb_set_logging", "gdb_source_command"]) {
    assert.ok(GDB_FORBIDDEN_TOOL_NAMES.includes(forbidden), forbidden);
    assert.ok(!GDB_TOOLS.includes(forbidden), forbidden);
  }
  const byName = Object.fromEntries(TOOLS.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.gdb_start.inputSchema.required, ["target"]);
  assert.deepEqual(byName.gdb_break.inputSchema.required, ["location"]);
  assert.deepEqual(byName.gdb_print.inputSchema.required, ["expression"]);
  assert.deepEqual(byName.gdb_memory.inputSchema.required, ["address"]);
  for (const tool of TOOLS) {
    assert.ok(tool.description.length > 10, tool.name);
    assert.equal(tool.inputSchema.type, "object");
  }
  for (const phrase of ["软链接", "不能", "裸地址", "函数调用", "确认"]) {
    assert.ok(TOOLS.some((tool) => tool.description.includes(phrase)), phrase);
  }
});

// ── 2. MI 编码 / 解析 / 白名单 ───────────────────────────────────────────────
test("MI：C 字符串转义往返、结果 / 异步 / 流记录解析", () => {
  const original = 'a b"c\\d\ne\tf';
  const quoted = miQuote(original);
  assert.equal(quoted, '"a b\\"c\\\\d\\ne\\tf"');
  assert.deepEqual(parseCStringAt(quoted, 0), { value: original, next: quoted.length });
  assert.equal(miArguments(["a", "b c", 'q"x']), '"a" "b c" "q\\"x"');
  assert.equal(parseCStringAt('"\\101\\x42"', 0).value, "AB");

  const result = parseMiLine('7^done,stack=[frame={level="0",addr="0x1",func="main",file="a.c",fullname="/w/a.c",line="3"},frame={level="1",func="x"}],value="he said \\"hi\\""');
  assert.equal(result.type, "result");
  assert.equal(result.token, 7);
  assert.equal(result.class, "done");
  assert.equal(result.results.stack.length, 2);
  assert.equal(result.results.stack[0].func, "main");
  assert.equal(result.results.stack[0].line, "3");
  assert.equal(result.results.value, 'he said "hi"');
  assert.deepEqual(frameOf(result.results.stack[0]), {
    level: 0, function: "main", file: "a.c", fullname: "/w/a.c", line: 3, address: "0x1",
  });

  const stopped = parseMiLine('*stopped,reason="breakpoint-hit",bkptno="1",frame={level="0",func="main",file="a.c",line="12"}');
  assert.equal(stopped.type, "exec-async");
  assert.equal(stopped.class, "stopped");
  assert.equal(stopped.results.reason, "breakpoint-hit");
  assert.equal(stopped.results.bkptno, "1");
  assert.equal(stopped.results.frame.func, "main");
  assert.equal(stopped.results.frame.line, "12");

  const locals = parseMiLine('3^done,locals=[{name="x",type="int",value="42"},{name="s",type="char *",value="0x1 \\"hi\\""}]');
  assert.equal(locals.results.locals.length, 2);
  assert.equal(locals.results.locals[1].value, '0x1 "hi"');

  const stream = parseMiLine('~"hello\\nworld"');
  assert.deepEqual(stream, { type: "stream", stream: "~", text: "hello\nworld" });
  assert.equal(parseMiLine("(gdb)").type, "prompt");
  assert.equal(parseMiLine("   "), null);
  assert.equal(parseMiLine("garbage").type, "unknown");
  assert.equal(parseMiLine('1^done,foo={bad').type, "malformed");
  assert.equal(miErrorText({ class: "error", results: { msg: "No symbol" } }), "No symbol");
  assert.equal(miErrorText({ class: "error", results: {} }).length > 0, true);
});

test("MI 命令白名单：只认引擎的固定命令；shell / python / target remote / source 命令全拒", () => {
  const allowed = [
    "-gdb-set confirm off",
    "-file-exec-file \"/x/libzcrun.so\"",
    "-environment-cd \"/w\"",
    "-exec-arguments \"--\" \"a\" \"/w/x.so\"",
    "-break-insert -f \"main\"",
    "-break-delete 1",
    "-exec-continue",
    "-exec-step",
    "-exec-next",
    "-exec-finish",
    "-stack-list-frames",
    "-stack-list-locals --simple-values",
    "-data-evaluate-expression \"a + b\"",
    "-data-read-memory-bytes 0x1000 4",
    '-interpreter-exec console "symbol-file"',
    '-gdb-set auto-load safe-path /data/app/files/gdb/18.1/lib',
    '-gdb-set auto-load libthread-db on',
    '-gdb-set libthread-db-search-path /data/app/files/gdb/18.1/lib',
    ...ALLOWED_CONSOLE_COMMANDS,
  ];
  for (const command of allowed) assert.equal(isAllowedMiCommand(command), true, command);
  const bad = [
    "-interpreter-exec console \"shell id\"",
    "-interpreter-exec console \"python import os\"",
    "-interpreter-exec console \"source /x.py\"",
    "-interpreter-exec console \"target remote :1234\"",
    "shell ls",
    "python print(1)",
    "-target-select remote 127.0.0.1:9999",
    "-gdb-set logging file /tmp/x",
    "-gdb-set logging on",
    "-gdb-set auto-load on",
    "-gdb-set auto-load off",
    "-gdb-set auto-load local-gdbinit on",
    "-gdb-set auto-load python-scripts on",
    "-gdb-set auto-load guile-scripts on",
    "-gdb-set auto-load scripts-directory /x",
    "-gdb-set auto-load safe-path /",
    "-gdb-set auto-load safe-path relative",
    "-gdb-set auto-load safe-path /a/../b",
    "-gdb-set auto-load safe-path /a//b",
    "-gdb-set auto-load safe-path /a b",
    "-gdb-set auto-load libthread-db off",
    "-gdb-set libthread-db-search-path relative",
    "-gdb-set libthread-db-search-path /a/../b",
    "-file-exec-file \"/x\n-interpreter-exec console \\\"shell id\\\"\"",
    "-break-insert \"main\"\n-interpreter-exec console \"shell id\"",
    "-data-evaluate-expression \"1\"\r",
    "-break-insert \"main\"\0",
    "",
  ];
  for (const command of bad) assert.equal(isAllowedMiCommand(command), false, JSON.stringify(command));
});

// ── 3. 输入校验 ─────────────────────────────────────────────────────────────
test("表达式：允许看值的语法，拒绝函数调用 / 赋值 / $ / 注入字符", () => {
  for (const expression of ["a + b", "p->name", "arr[3]", "x == 2 && y != 3", "(int)x", "*p", "&x", "a ? b : c", '"hi"', "'c'", "s.field[1].x", "sizeof x", "vals[0] + vals[1]"]) {
    assert.equal(validateExpression(expression).ok, true, expression);
  }
  for (const expression of [
    "foo()",
    "foo (1)",
    "p->fn(2)",
    "arr[i](x)",
    "(fp)(1)",
    "((int(*)(int))addr)(x)",
    "x = 1",
    "x += 1",
    "x++",
    "$pc",
    "$_gdb_setting",
    "a; shell id",
    "a\nb",
    "a`id`",
    "a @ b",
    "a, b",
    "",
    "   ",
    "x".repeat(GDB_LIMITS.maxExpressionLength + 1),
    "foo(\"a\")",
    "\"unterminated",
  ]) {
    assert.equal(validateExpression(expression).ok, false, JSON.stringify(expression));
  }
  assert.equal(validatePrintInput({ expression: "a + b" }).ok, true);
  assert.equal(validatePrintInput({ expression: "foo()" }).ok, false);
  assert.equal(validatePrintInput({ expression: "a", extra: 1 }).ok, false);
});

test("断点位置：函数名或 文件:行号；裸地址和特殊语法拒绝；条件也禁函数调用", () => {
  assert.deepEqual(parseBreakLocation("main"), { ok: true, kind: "symbol", symbol: "main" });
  assert.deepEqual(parseBreakLocation("helper_2"), { ok: true, kind: "symbol", symbol: "helper_2" });
  assert.deepEqual(parseBreakLocation("src/main.c:12"), { ok: true, kind: "fileLine", file: "src/main.c", line: 12 });
  assert.deepEqual(parseBreakLocation("/tmp/a/main.c:1"), { ok: true, kind: "fileLine", file: "/tmp/a/main.c", line: 1 });
  for (const location of ["0x401234", "0X401234", "*0x401234", "12345", "0x123:4", "main()", "main; shell", "foo:bar", "a::b", "src/../x.c:1", "", "main\nevil", "src/main.c:0", "src/main.c:abc", "src/a:b.c:12", "*main", "foo bar"]) {
    assert.equal(parseBreakLocation(location).ok, false, JSON.stringify(location));
  }
  const breakOk = validateBreakInput({ location: "src/main.c:12", condition: "x > 2", ignore: 3 });
  assert.equal(breakOk.ok, true);
  assert.equal(breakOk.value.location.kind, "fileLine");
  assert.equal(breakOk.value.condition, "x > 2");
  assert.equal(breakOk.value.ignore, 3);
  assert.equal(validateBreakInput({ location: "main", condition: "helper()" }).ok, false);
  assert.equal(validateBreakInput({ location: "main", ignore: -1 }).ok, false);
  assert.equal(validateBreakInput({ location: "main", extra: 1 }).ok, false);
  assert.equal(validateBreakpointIdInput({ id: "bp-1" }).ok, true);
  for (const id of ["bp-0", "bp-", "0", "bp-1; shell", "BP-1", ""]) assert.equal(validateBreakpointIdInput({ id }).ok, false, id);
});

test("start / restart / memory / source / 无参数工具的边界", () => {
  const start = validateStartInput({ target: "/w/x.so", args: ["a", "b c"], argv0: "prog" });
  assert.equal(start.ok, true);
  assert.equal(start.target, "/w/x.so");
  assert.deepEqual(start.args, ["a", "b c"]);
  assert.equal(start.argv0, "prog");
  assert.equal(validateStartInput({ target: "x.so" }).ok, false);
  assert.equal(validateStartInput({ target: "/w/../x.so" }).ok, false);
  assert.equal(validateStartInput({ target: "/w/x.so\n" }).ok, false);
  assert.equal(validateStartInput({ target: "/w/x.so", args: "no" }).ok, false);
  assert.equal(validateStartInput({ target: "/w/x.so", args: [1] }).ok, false);
  assert.equal(validateStartInput({ target: "/w/x.so", args: ["x".repeat(GDB_LIMITS.maxArgLength + 1)] }).ok, false);
  assert.equal(validateStartInput({ target: "/w/x.so", mystery: 1 }).ok, false);

  const restart = validateRestartInput({ args: ["new"] });
  assert.equal(restart.ok, true);
  assert.deepEqual(restart.value.args, ["new"]);
  assert.equal(restart.value.target, undefined);
  assert.equal(validateRestartInput({ target: "relative.so" }).ok, false);

  assert.equal(validateMemoryInput({ address: "0x7f00", length: 16 }).ok, true);
  assert.equal(validateMemoryInput({ address: "0XABCDEF" }).ok, true);
  for (const input of [{ address: "1234" }, { address: "0x" }, { address: "0x1; shell" }, { address: "0x1", length: 0 }, { address: "0x1", length: 257 }, { address: "0x1", length: 1.5 }, { address: "0x1", extra: 1 }]) {
    assert.equal(validateMemoryInput(input).ok, false, JSON.stringify(input));
  }

  assert.equal(validateSourceInput({}).ok, true);
  assert.equal(validateSourceInput({ file: "src/main.c", line: 3, context: 2 }).ok, true);
  assert.equal(validateSourceInput({ file: "src/../x.c", line: 1 }).ok, false);
  assert.equal(validateSourceInput({ line: 1 }).ok, false);
  assert.equal(validateSourceInput({ file: "src/main.c", line: 0 }).ok, false);
  assert.equal(validateSourceInput({ file: "src/main.c", line: 1, context: 21 }).ok, false);

  assert.equal(validateExecutionInput({}).ok, true);
  assert.equal(validateExecutionInput({ timeoutMs: 1000 }).ok, true);
  assert.equal(validateExecutionInput({ timeoutMs: 999 }).ok, false);
  assert.equal(validateExecutionInput({ timeoutMs: 60001 }).ok, false);
  assert.equal(validateEmptyInput({}).ok, true);
  assert.equal(validateEmptyInput({ x: 1 }).ok, false);
  assert.equal(truncateText("abcdef", 3), "…（输出已截断）");
  assert.ok(Buffer.byteLength(truncateText("汉字".repeat(1000), 100), "utf8") <= 120);
});

// ── 4. 工作区 / 目标 / 源码 / 护栏规则 / 环境 ─────────────────────────────────
test("目标校验：必须是当前工作区里的普通 .so，拒软链 / .. / 工作区外 / 非 .so / 目录", () => {
  const layout = makeLayout("targets");
  const workspace = resolveWorkspace({ appDir: layout.appDir });
  assert.equal(workspace.root, layout.workspaceRoot);
  assert.equal(workspace.exact, false);
  const valid = validateWorkspaceTarget({ target: join(layout.ws, "build", "prog.so"), workspace });
  assert.equal(valid.real, join(layout.ws, "build", "prog.so"));
  assert.equal(valid.relative, "ws-1/build/prog.so");
  assert.equal(valid.workspaceDir, layout.ws);

  const rejected = [
    join(layout.ws, "build", "link.so"),
    join(layout.ws, "build", "outside-link.so"),
    join(layout.ws, "build", "other.txt"),
    join(layout.ws, "dir.so"),
    join(layout.ws, "build", "missing.so"),
    layout.outside,
    `${layout.ws}/build/../build/prog.so`,
    "build/prog.so",
    join(layout.ws, "build", "prog.so") + "\n",
  ];
  for (const target of rejected) {
    assert.throws(() => validateWorkspaceTarget({ target, workspace }), /工作区|符号链接|\.\.|\.so|普通文件|不存在|绝对路径|控制字符|多余/, String(target));
  }

  // 显式指定单个工作区：cwd 就是它，允许直接放在其下；工作区外仍然拒绝。
  const exact = resolveWorkspace({ appDir: layout.appDir, workspace: layout.ws });
  assert.equal(exact.exact, true);
  assert.equal(exact.root, layout.ws);
  const exactTarget = validateWorkspaceTarget({ target: join(layout.ws, "build", "prog.so"), workspace: exact });
  assert.equal(exactTarget.workspaceDir, layout.ws);

  // 工作区里直接放的 .so（默认父目录模式）不行：那是 workspace 根下的散文件。
  const loose = join(layout.workspaceRoot, "loose.so");
  writeFileSync(loose, "loose");
  assert.throws(() => validateWorkspaceTarget({ target: loose, workspace }), /子目录/);

  // 源文件：相对 / 绝对都认，仍拒软链 / .. / 工作区外。
  const src = resolveWorkspaceSourceFile({ file: "src/main.c", workspace, contextBase: layout.ws });
  assert.equal(src.real, join(layout.ws, "src", "main.c"));
  assert.equal(src.relative, "ws-1/src/main.c");
  assert.equal(resolveWorkspaceSourceFile({ file: join(layout.ws, "src", "main.c"), workspace }).real, join(layout.ws, "src", "main.c"));
  for (const bad of ["src/link.c", "src/../src/main.c", join(layout.ws, "src", "link.c"), `${layout.ws}/src/../src/main.c`, layout.outside, "src/missing.c"]) {
    assert.throws(() => resolveWorkspaceSourceFile({ file: bad, workspace, contextBase: layout.ws }), /符号链接|\.\.|工作区|不存在|路径/, bad);
  }
  const slice = readSourceSlice({ file: join(layout.ws, "src", "main.c"), line: 4, context: 1 });
  assert.equal(slice.startLine, 3);
  assert.equal(slice.endLine, 5);
  assert.equal(slice.lines.length, 3);
  assert.ok(slice.lines[1].text.includes("int a = 41"));
  assert.throws(() => readSourceSlice({ file: join(layout.ws, "src", "main.c"), line: 99 }), /没有第 99 行/);
});

test("目标环境固定 LD_LIBRARY_PATH=nativeDir、不带令牌/observe/PYTHON*/继承的 LD_*；GDB 环境 LD_PRELOAD 只有 libzcgdbfs.so", () => {
  const targetEnv = buildTargetEnvironment({
    guardRulesPath: "/app/files/run/guard-rules.json",
    workspaceDir: "/w/ws-1",
    nativeDir: "/native/lib/arm64",
  });
  assert.deepEqual(Object.keys(targetEnv).sort(), ["HOME", "LC_ALL", "LD_LIBRARY_PATH", "PATH", "ZCODE_GUARD_RULES"]);
  assert.equal(targetEnv.ZCODE_GUARD_RULES, "/app/files/run/guard-rules.json");
  assert.equal(targetEnv.LD_LIBRARY_PATH, "/native/lib/arm64");
  for (const key of Object.keys(targetEnv)) {
    assert.ok(!/^PYTHON|^PIP_|^NODE_|TOKEN|OBSERVE|ZCODE_GUARD_MODE|ZCODE_SERVER|ZCODE_CLI|ZCODE_VAULT/.test(key), key);
    if (key.startsWith("LD_")) assert.equal(key, "LD_LIBRARY_PATH");
  }
  const gdbEnv = buildGdbEnvironment({ sandboxLib: "/native/libzcgdbfs.so", sandboxRulesPath: "/app/files/run/gdb-sandbox.rules" });
  assert.equal(gdbEnv.LD_PRELOAD, "/native/libzcgdbfs.so");
  assert.ok(!gdbEnv.LD_PRELOAD.includes("libzcguard"));
  assert.equal(gdbEnv[GDB_SANDBOX_RULES_ENV], "/app/files/run/gdb-sandbox.rules");
  assert.equal(Object.keys(gdbEnv).filter((key) => key.startsWith("LD_")).length, 1);
  assert.ok(!("HOME" in gdbEnv) && !("TMPDIR" in gdbEnv), "GDB 沙箱没有任何可写目录，不设 HOME/TMPDIR");
  assert.deepEqual(Object.keys(gdbEnv).sort(), ["LANG", "LC_ALL", "LD_PRELOAD", GDB_SANDBOX_RULES_ENV]);
  assert.ok(!Object.keys(gdbEnv).some((key) => /TOKEN|OBSERVE|PYTHON|ZCODE_GUARD_RULES|ZCODE_GUARD_MODE|ZCODE_SERVER|ZCODE_CLI/.test(key)), Object.keys(gdbEnv).join(","));
  assert.deepEqual(gdbArguments({ dataDirectory: "/app/files/gdb/18.1/share/gdb" }), [
    "--nx", "--nh", "-q", "--interpreter=mi2", "--data-directory=/app/files/gdb/18.1/share/gdb",
    "-iex", "set auto-load off", "-iex", "set may-call-functions off",
  ]);
  assert.throws(() => buildGdbEnvironment({ sandboxLib: "/native/libzcguard.so", sandboxRulesPath: "/x" }));
});

test("libthread-db 启动序列：只对可信、已校验的 gdbHome/lib 设 safe-path → 只开 auto-load libthread-db → search-path；负例全部不生成", () => {
  const layout = makeLayout("libthread");
  const libDir = join(layout.gdbRoot, "lib");
  mkdirSync(libDir, { recursive: true });
  writeFileSync(join(libDir, "libthread_db.so.1"), "thread db\n");
  const commands = libthreadDbStartupCommands({ gdbHome: layout.gdbRoot, appDir: layout.appDir });
  assert.deepEqual(commands, [
    `-gdb-set auto-load safe-path ${libDir}`,
    "-gdb-set auto-load libthread-db on",
    `-gdb-set libthread-db-search-path ${libDir}`,
  ]);
  // 全局关闭仍在固定 argv 里（这些命令只是随后单独重新打开 libthread-db）。
  const argv = gdbArguments({ dataDirectory: layout.dataDir });
  assert.ok(argv.includes("-iex"));
  assert.ok(argv.includes("set auto-load off"));
  assert.ok(argv.includes("set may-call-functions off"));
  // 这些命令全部通过 MI 白名单。
  for (const command of commands) assert.equal(isAllowedMiCommand(command), true, command);

  // 负例：没有 libthread_db.so.1。
  const missing = makeLayout("libthread-missing");
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: missing.gdbRoot, appDir: missing.appDir }), []);
  // 负例：lib 目录是符号链接。
  const linkLibEnv = makeLayout("libthread-linkdir");
  const realLib = join(linkLibEnv.base, "real-lib");
  mkdirSync(realLib, { recursive: true });
  writeFileSync(join(realLib, "libthread_db.so.1"), "x");
  symlinkSync(realLib, join(linkLibEnv.gdbRoot, "lib"));
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: linkLibEnv.gdbRoot, appDir: linkLibEnv.appDir }), []);
  // 负例：libthread_db.so.1 本身是符号链接。
  const linkFileEnv = makeLayout("libthread-linkfile");
  mkdirSync(join(linkFileEnv.gdbRoot, "lib"), { recursive: true });
  const outside = join(linkFileEnv.base, "outside-thread.so");
  writeFileSync(outside, "x");
  symlinkSync(outside, join(linkFileEnv.gdbRoot, "lib", "libthread_db.so.1"));
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: linkFileEnv.gdbRoot, appDir: linkFileEnv.appDir }), []);
  // 负例：gdbHome 不在 files/gdb 下面 / 带 .. / 路径含不允许字符（空格）。
  const outsideHome = join(layout.base, "gdb-outside");
  mkdirSync(join(outsideHome, "lib"), { recursive: true });
  writeFileSync(join(outsideHome, "lib", "libthread_db.so.1"), "x");
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: outsideHome, appDir: layout.appDir }), []);
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: `${layout.gdbRoot}/18.1/../18.1`, appDir: layout.appDir }), []);
  const weirdHome = join(layout.files, "gdb", "18 1");
  mkdirSync(join(weirdHome, "lib"), { recursive: true });
  writeFileSync(join(weirdHome, "lib", "libthread_db.so.1"), "x");
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: weirdHome, appDir: layout.appDir }), []);
  assert.deepEqual(libthreadDbStartupCommands({ gdbHome: layout.gdbRoot, appDir: "" }), []);
});

test("护栏规则：缺 ZCODE_GUARD_RULES / 不在 files/run / 坏 JSON / 不覆盖工作区都拒绝", () => {
  const layout = makeLayout("guard");
  const good = resolveGuardRules({ guardRulesPath: layout.guardRules, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot, env: {} });
  assert.equal(good.path, layout.guardRules);
  assert.throws(() => resolveGuardRules({ env: {}, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot }), /缺少 ZCODE_GUARD_RULES/);
  assert.throws(() => resolveGuardRules({ env: { ZCODE_GUARD_RULES: join(layout.base, "nope.json") }, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot }), /不存在/);
  const outsideRules = join(layout.base, "guard-rules.json");
  writeFileSync(outsideRules, readFileSync(layout.guardRules));
  assert.throws(() => resolveGuardRules({ guardRulesPath: outsideRules, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot }), /files\/run/);
  const badJson = join(layout.files, "run", "bad.json");
  writeFileSync(badJson, "{not json");
  assert.throws(() => resolveGuardRules({ guardRulesPath: badJson, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot }), /JSON/);
  const notCover = join(layout.files, "run", "not-cover.json");
  writeFileSync(notCover, JSON.stringify({ rw: ["/tmp/only"], ro: [], protected: [], secret: [] }));
  assert.throws(() => resolveGuardRules({ guardRulesPath: notCover, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot }), /没有覆盖当前工作区/);
  const envGood = resolveGuardRules({ env: { ZCODE_GUARD_RULES: layout.guardRules }, appDir: layout.appDir, workspaceRoot: layout.workspaceRoot });
  assert.equal(envGood.path, layout.guardRules);
});

test("数据目录：dataDirectory / gdb-home 标记 / share/gdb，缺了拒绝", () => {
  const layout = makeLayout("data");
  assert.equal(resolveDataDirectory({ appDir: layout.appDir, dataDirectory: layout.dataDir, env: {} }), layout.dataDir);
  assert.throws(() => resolveDataDirectory({ appDir: layout.appDir, env: {} }), /数据目录没有就绪/);
  const marker = join(layout.files, "run", "gdb-home");
  writeFileSync(marker, `${layout.gdbRoot}\n`);
  assert.equal(resolveDataDirectory({ appDir: layout.appDir, env: {} }), layout.dataDir);
  const outside = join(layout.base, "gdb-outside");
  mkdirSync(join(outside, "share", "gdb"), { recursive: true });
  assert.throws(() => resolveDataDirectory({ appDir: layout.appDir, dataDirectory: join(outside, "share", "gdb"), env: {} }), /files\/gdb/);
  writeFileSync(marker, `${outside}\n`);
  assert.throws(() => resolveDataDirectory({ appDir: layout.appDir, env: {} }), /files\/gdb/);
});

// ── 5. 专用沙箱规则（和 tools/native/gdb-sandbox.c 的逐行格式一致）────────────────
test("沙箱规则：逐行格式 / 和原生解析器同一套限制 / 覆盖必需目录 / 缺规则 fail-closed", () => {
  const layout = makeLayout("sandbox");
  const runner = join(layout.nativeDir, "libzcrun.so");
  const built = buildGdbSandboxRules({
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  });
  assert.equal(built.version, GDB_SANDBOX_VERSION);
  assert.equal(built.appDir, layout.appDir);
  assert.ok(built.allowRead.includes(layout.nativeDir));
  assert.ok(built.allowRead.includes(layout.dataDir));
  assert.ok(built.allowRead.includes(layout.ws));
  assert.ok(!built.allowRead.includes(layout.workspaceRoot), "只放当前目标工作区，不放工作区父目录");
  assert.ok(built.allowRead.every((path) => !path.startsWith("/proc") && !path.startsWith("/dev") && !path.startsWith("/storage")), "规则里不能写 /proc /dev /storage");
  assert.deepEqual(built.allowExec, [runner]);
  const text = formatGdbSandboxRules(built);
  assert.ok(text.startsWith("version=1\napp-dir="));
  assert.ok(text.endsWith("\n"));
  assert.ok(text.split("\n")[0] === "version=1");
  const lines = text.trim().split("\n");
  assert.equal(lines.filter((line) => line.startsWith("version=")).length, 1);
  assert.ok(lines.includes(`app-dir=${layout.appDir}`));
  assert.ok(lines.includes(`allow-read=${layout.ws}`));
  assert.ok(lines.includes(`allow-exec=${runner}`));
  const parsed = parseGdbSandboxRulesText(text, {
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  });
  assert.deepEqual(parsed, built);
  assert.deepEqual(validateGdbSandboxRulesText(text, { workspaceDir: layout.ws }), built);

  const base = built;
  const required = {
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  };
  assert.throws(() => validateGdbSandboxRules({ ...base, extra: true }), /字段/);
  assert.throws(() => validateGdbSandboxRules({ ...base, version: 2 }), /版本/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: [] }), /allow-read/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: ["/"] }), /根目录/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: [layout.appDir] }, required), /覆盖了 app-dir/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: [join(layout.appDir, "shared_prefs")] }, required), /秘密目录/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: ["relative"] }, required), /绝对路径/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: [join(layout.files, "home")] }, required), /祖先|覆盖/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: [layout.ws] }, required), /没有覆盖/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowExec: [] }, required), /allow-exec/);
  assert.throws(() => validateGdbSandboxRules({ ...base, allowExec: [join(layout.appDir, "shared_prefs", "x")] }, required), /不存在|秘密目录/);
  const many = [];
  for (let i = 0; i < GDB_SANDBOX_MAX_READ + 1; i += 1) {
    const dir = join(layout.appDir, "allow-many", String(i));
    mkdirSync(dir, { recursive: true });
    many.push(dir);
  }
  assert.throws(() => validateGdbSandboxRules({ ...base, allowRead: many }, required), /太多/);
  assert.throws(() => parseGdbSandboxRulesText("version=1\napp-dir=" + layout.appDir + "\nunknown=x\n"), /不认识的键/);
  assert.throws(() => parseGdbSandboxRulesText("foo=bar\n"), /version/);
  assert.throws(() => parseGdbSandboxRulesText(`version=1\nallow-read=${layout.ws}\n`), /app-dir/);
  assert.throws(() => parseGdbSandboxRulesText(`version=2\napp-dir=${layout.appDir}\n`), /版本/);
  assert.throws(() => parseGdbSandboxRulesText(`version=1\napp-dir=${layout.appDir}\nallow-read=/\n`), /根目录/);
  assert.throws(() => parseGdbSandboxRulesText(`version=1\napp-dir=${layout.appDir}\nallow-read=${layout.appDir}/shared_prefs\n`), /秘密目录/);

  // 参数对象：校验后写进 files/run/gdb-sandbox.rules（文本格式）。
  const fromParam = resolveGdbSandboxRules({
    options: { sandboxRules: built },
    env: {},
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  });
  assert.equal(fromParam.source, "param");
  assert.equal(fromParam.path, join(layout.files, "run", GDB_SANDBOX_DEFAULT_FILE));
  assert.equal(readFileSync(fromParam.path, "utf8"), text);

  // 可信文件：explicit path / env。
  const loaded = loadGdbSandboxRulesFile(fromParam.path, { appDir: layout.appDir, required });
  assert.equal(loaded.path, fromParam.path);
  assert.equal(loaded.text, text);
  const fromFile = resolveGdbSandboxRules({
    options: { sandboxRulesPath: fromParam.path },
    env: {},
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  });
  assert.equal(fromFile.source, "file");
  const fromEnv = resolveGdbSandboxRules({
    options: {},
    env: { [GDB_SANDBOX_RULES_ENV]: fromParam.path },
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  });
  assert.equal(fromEnv.source, "file");
  const outsideFile = join(layout.base, "rules.txt");
  writeFileSync(outsideFile, text);
  assert.throws(() => resolveGdbSandboxRules({
    options: { sandboxRulesPath: outsideFile },
    env: {},
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  }), /files\/run/);
  const badTextFile = join(layout.files, "run", "bad-sandbox.rules");
  writeFileSync(badTextFile, "version=2\n");
  assert.throws(() => resolveGdbSandboxRules({
    options: { sandboxRulesPath: badTextFile },
    env: {},
    appDir: layout.appDir,
    nativeDir: layout.nativeDir,
    dataDirectory: layout.dataDir,
    workspaceDir: layout.ws,
    runner,
  }), /版本/);

  // 缺规则 / 缺可信参数：失败关闭。
  assert.throws(() => resolveGdbSandboxRules({ options: {}, env: {}, appDir: "", nativeDir: layout.nativeDir, dataDirectory: layout.dataDir, workspaceDir: layout.ws, runner }), /缺少 GDB 专用沙箱规则/);
  const fresh = makeLayout("sandbox-missing");
  assert.throws(() => resolveGdbSandboxRules({ options: {}, env: {}, appDir: fresh.appDir }), /缺少 GDB 专用沙箱规则/);
  // 参数齐全：每次会话按当前工作区重新生成。
  const generated = resolveGdbSandboxRules({
    options: {},
    env: {},
    appDir: fresh.appDir,
    nativeDir: fresh.nativeDir,
    dataDirectory: fresh.dataDir,
    workspaceDir: fresh.ws,
    runner: join(fresh.nativeDir, "libzcrun.so"),
  });
  assert.equal(generated.source, "generated");
  assert.equal(generated.path, join(fresh.files, "run", GDB_SANDBOX_DEFAULT_FILE));
  assert.ok(readFileSync(generated.path, "utf8").includes(`allow-read=${fresh.ws}`));
  // 写文件只准在 files/run 下面。
  assert.throws(() => writeGdbSandboxRulesFile(join(fresh.base, "x.rules"), generated.text, { appDir: fresh.appDir }), /files\/run/);
});

test("write-rules helper：只写 <appDir>/files/run 下的规范路径，别的地方拒绝；别名路径能解析；stderr 不丢", () => {
  const layout = makeLayout("rules-helper");
  const helper = join(engineDir, "gdb", "write-rules.mjs");
  const good = join(layout.files, "run", "gdb-sandbox.rules");
  const text = `version=1\napp-dir=${layout.appDir}\nallow-read=${layout.ws}\n`;
  const ok = spawnSync(process.execPath, [helper, layout.appDir, good], { input: text, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readFileSync(good, "utf8"), text);
  // 临时文件是唯一名字的，写完不留残渣。
  assert.deepEqual(readdirSync(join(layout.files, "run")).filter((name) => name.includes(".tmp")), []);
  const outside = join(layout.files, "gdb-outside.rules");
  const bad = spawnSync(process.execPath, [helper, layout.appDir, outside], { input: text, encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /gdb-write-rules: rules path must be under files\/run/);
  assert.equal(existsSync(outside), false);
  const traversal = join(layout.files, "run", "..", "gdb-sandbox.rules");
  const bad2 = spawnSync(process.execPath, [helper, layout.appDir, traversal], { input: text, encoding: "utf8" });
  assert.notEqual(bad2.status, 0);
  assert.match(bad2.stderr, /gdb-write-rules:/);
  symlinkSync(good, join(layout.files, "run", "link.rules"));
  const bad3 = spawnSync(process.execPath, [helper, layout.appDir, join(layout.files, "run", "link.rules")], { input: text, encoding: "utf8" });
  assert.notEqual(bad3.status, 0, "helper 不能跟符号链接写出去");
  assert.match(bad3.stderr, /gdb-write-rules: rules path must not contain symlinks|gdb-write-rules: rules path is not a regular file/);
  // /data/user/0 与 /data/data 这种互为符号链接的路径别名：appDir 参数和规则路径分别用两种写法都能落到真实 files/run。
  const aliasApp = join(layout.base, "app-alias");
  symlinkSync(layout.appDir, aliasApp);
  const aliasPath = join(aliasApp, "files", "run", "alias-path.rules");
  const viaAliasPath = spawnSync(process.execPath, [helper, layout.appDir, aliasPath], { input: text, encoding: "utf8" });
  assert.equal(viaAliasPath.status, 0, viaAliasPath.stderr);
  assert.equal(readFileSync(join(layout.files, "run", "alias-path.rules"), "utf8"), text);
  const canonicalPath = join(layout.files, "run", "alias-app.rules");
  const viaAliasApp = spawnSync(process.execPath, [helper, aliasApp, canonicalPath], { input: text, encoding: "utf8" });
  assert.equal(viaAliasApp.status, 0, viaAliasApp.stderr);
  assert.equal(readFileSync(canonicalPath, "utf8"), text);
  // sandbox 的同步写入也认别名路径，返回真实路径。
  const aliasWritten = writeGdbSandboxRulesFile(join(aliasApp, "files", "run", "sandbox-alias.rules"), text, { appDir: layout.appDir });
  assert.equal(aliasWritten, join(layout.files, "run", "sandbox-alias.rules"));
  assert.equal(readFileSync(aliasWritten, "utf8"), text);
});

test("rules-writer：file-guard 下用干净 env / 显式 --jitless；close 收齐 stderr；退出码与截断脱敏原因回传并进日志", async () => {
  const layout = makeLayout("rules-writer-unit");
  const symbol = Symbol.for("zcode.p26.fileGuard");
  const had = Object.prototype.hasOwnProperty.call(globalThis, symbol);
  const previousSymbol = globalThis[symbol];
  const previousNodeOptions = process.env.NODE_OPTIONS;
  const previousSecret = process.env.ZCODE_TEST_API_TOKEN;
  globalThis[symbol] = { rules: {} };
  process.env.NODE_OPTIONS = "--jitless";
  const secret = "test-secret-value-0123456789";
  process.env.ZCODE_TEST_API_TOKEN = secret;
  const mockChild = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.resume = () => {};
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = () => {};
    child.kill = (signal) => {
      child.killed = signal;
      if (child.interval) clearInterval(child.interval);
    };
    return child;
  };
  try {
    const path = join(layout.files, "run", "gdb-sandbox.rules");
    let captured = null;
    const logs = [];
    const spawn = (binary, args, options) => {
      captured = { binary, args, options };
      const child = mockChild();
      setImmediate(() => {
        child.stderr.emit("data", Buffer.from(`\u001b[31mgdb-write-rules: boom ${secret}\u001b[0m\nsecond line\n`));
        // 故意先 exit、稍后才把 stderr 读完再 close：旧实现用 exit 会拿到空 stderr。
        child.emit("exit", 1, null);
        setTimeout(() => child.emit("close", 1, null), 15);
      });
      return child;
    };
    await assert.rejects(
      writeGdbSandboxRulesForProcess({
        path,
        text: "version=1\n",
        appDir: layout.appDir,
        spawn,
        nodeBin: process.execPath,
        log: (line) => logs.push(line),
      }),
      (error) => {
        assert.equal(error.name, "GdbSandboxRulesError");
        assert.match(error.message, /^写 GDB 沙箱规则失败/);
        assert.match(error.message, /helper 退出码 1/);
        assert.match(error.message, /boom/);
        assert.match(error.message, /second line/);
        assert.ok(!error.message.includes(secret), "返回给模型的内容不能带环境里的秘密值");
        assert.ok(!error.message.includes("\u001b"), "不能带 ANSI 控制字符");
        assert.ok(!error.message.includes("\n"), "helper stderr 要压成一行");
        assert.ok(Buffer.byteLength(error.message, "utf8") < 1024);
        return true;
      },
    );
    assert.equal(captured.binary, process.execPath);
    assert.deepEqual(captured.args.slice(0, 1), ["--jitless"], "当前进程带 --jitless 时 helper 也要带，不能把 NODE_OPTIONS 整份传过去");
    assert.equal(captured.args[1], join(engineDir, "gdb", "write-rules.mjs"));
    assert.deepEqual(captured.args.slice(2), [layout.appDir, path]);
    assert.deepEqual(captured.options.env, { PATH: "/system/bin:/system/xbin", LC_ALL: "C", LANG: "C" });
    assert.equal(captured.options.detached, false);
    assert.equal(Object.keys(captured.options.env).includes("NODE_OPTIONS"), false);
    assert.equal(captured.options.env.ZCODE_TEST_API_TOKEN, undefined);
    assert.ok(logs.some((line) => line.includes("gdb write-rules helper failed (code 1)") && line.includes("boom") && !line.includes(secret)));

    // stderr 很长时两条路径（返回值 / 日志）都要截断。
    const hugeLogs = [];
    const hugeSpawn = () => {
      const child = mockChild();
      setImmediate(() => {
        child.stderr.emit("data", Buffer.from(`x${"啊".repeat(5000)}\n`));
        child.emit("close", 2, null);
      });
      return child;
    };
    await assert.rejects(
      writeGdbSandboxRulesForProcess({
        path,
        text: "version=1\n",
        appDir: layout.appDir,
        spawn: hugeSpawn,
        nodeBin: process.execPath,
        log: (line) => hugeLogs.push(line),
      }),
      (error) => {
        assert.match(error.message, /helper 退出码 2/);
        assert.ok(Buffer.byteLength(error.message, "utf8") < 1024);
        assert.ok(error.message.includes("…"));
        return true;
      },
    );
    assert.ok(hugeLogs.length === 1 && Buffer.byteLength(hugeLogs[0], "utf8") < 1400, "日志里的 helper stderr 也要有限");

    // spawn 本身失败：带 errno 原因，不只一句笼统失败。
    const spawnErrorLogs = [];
    const spawnError = (binary, args, options) => {
      const child = mockChild();
      setImmediate(() => child.emit("error", Object.assign(new Error(`spawn ${binary} ENOENT`), { code: "ENOENT" })));
      return child;
    };
    await assert.rejects(
      writeGdbSandboxRulesForProcess({
        path,
        text: "version=1\n",
        appDir: layout.appDir,
        spawn: spawnError,
        nodeBin: "/nonexistent/node",
        log: (line) => spawnErrorLogs.push(line),
      }),
      (error) => {
        assert.match(error.message, /ENOENT/);
        return true;
      },
    );
    assert.ok(spawnErrorLogs.some((line) => line.includes("spawn failed (ENOENT)")));

    // 超时：杀掉 helper，日志与错误带上超时和已经收到的 stderr。
    const timeoutLogs = [];
    let timeoutChild = null;
    const hangingSpawn = () => {
      const child = mockChild();
      child.interval = setInterval(() => {}, 1000);
      setImmediate(() => child.stderr.emit("data", Buffer.from("starting up\n")));
      timeoutChild = child;
      return child;
    };
    await assert.rejects(
      writeGdbSandboxRulesForProcess({
        path,
        text: "version=1\n",
        appDir: layout.appDir,
        spawn: hangingSpawn,
        nodeBin: process.execPath,
        timeoutMs: 40,
        log: (line) => timeoutLogs.push(line),
      }),
      (error) => {
        assert.match(error.message, /写 GDB 沙箱规则超时/);
        assert.match(error.message, /starting up/);
        return true;
      },
    );
    assert.equal(timeoutChild.killed, "SIGKILL");
    assert.ok(timeoutLogs.some((line) => line.includes("timeout after 40ms") && line.includes("starting up")));
  } finally {
    if (had) globalThis[symbol] = previousSymbol;
    else delete globalThis[symbol];
    if (previousNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousNodeOptions;
    if (previousSecret === undefined) delete process.env.ZCODE_TEST_API_TOKEN;
    else process.env.ZCODE_TEST_API_TOKEN = previousSecret;
  }
});

// ── 6. register（stdio 型，不再登记全局 URL/令牌）─────────────────────────────
test("register：stdio command=nodeBin + agent-server.mjs；旧 http URL/令牌清掉；所有 gdb 工具 disallowTools；坏配置不动", () => {
  const home = join(root, "home-register");
  mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
  const configFile = zcodeConfigPath(home);
  const allowedBefore = [
    "Read",
    "mcp__zcode_documents__read_document",
    ...gdbAllToolNames(),
    ...GDB_FORBIDDEN_TOOL_NAMES.map((name) => `mcp__${GDB_SERVER_NAME}__${name}`),
  ];
  const oldToken = "old-http-token-should-disappear";
  writeFileSync(configFile, JSON.stringify({
    mcp: {
      servers: {
        zcode_documents: { enabled: true },
        zcode_gdb: {
          type: "http",
          url: "http://127.0.0.1:43210/mcp",
          headers: { Authorization: `Bearer ${oldToken}` },
          enabled: true,
        },
      },
    },
    permission: { allowedTools: allowedBefore },
    other: { keep: true },
  }));
  const nodeBin = "/app/lib/libdshnode.so";
  const engineDir = "/app/files/engine/1.7.5";
  const broker = { port: 45678, token: "broker-token-0123456789abcdef0123456789abcdef" };
  const entry = registerGdbServer({ home, nodeBin, engineDir, broker, log: () => {} });
  assert.equal(entry.command, nodeBin);
  assert.deepEqual(entry.args, [join(engineDir, "gdb", "agent-server.mjs")]);
  assert.deepEqual(entry.env, {
    [GDB_BROKER_PORT_ENV]: String(broker.port),
    [GDB_BROKER_TOKEN_ENV]: broker.token,
  });
  assert.equal("ZCODE_NATIVE_GUARD" in entry.env, false, "GDB 不再由代理进程 spawn，不再依赖 ZCODE_NATIVE_GUARD=0 假设");
  assert.equal(entry.enabled, true);
  assert.ok(entry.timeoutMs >= 120_000);
  assert.equal("type" in entry, false);
  assert.equal("url" in entry, false);
  assert.equal("headers" in entry, false);
  const rawConfig = readFileSync(configFile, "utf8");
  const config = JSON.parse(rawConfig);
  assert.equal(config.mcp.servers[GDB_SERVER_NAME].command, nodeBin);
  assert.ok(!rawConfig.includes("http://127.0.0.1:43210/mcp"), "旧的全局 URL 必须被清掉");
  assert.ok(!rawConfig.includes(oldToken), "旧的令牌必须被清掉");
  assert.ok(rawConfig.includes("zcode_gdb"));
  assert.ok(config.mcp.servers.zcode_documents, "别的服务器不能动");
  assert.deepEqual(config.other, { keep: true });
  assert.deepEqual(config.permission.allowedTools, ["Read", "mcp__zcode_documents__read_document"]);
  assert.equal(gdbDisallowedToolNames().length, GDB_DISALLOWED_TOOL_NAMES.length);

  const badCases = [
    { nodeBin: "", engineDir, broker },
    { nodeBin, engineDir: "", broker },
    { nodeBin: "", engineDir: "", broker },
    { nodeBin, engineDir, broker: null },
    { nodeBin, engineDir, broker: { port: 0, token: broker.token } },
    { nodeBin, engineDir, broker: { port: 45678, token: "" } },
  ];
  for (const bad of badCases) {
    writeFileSync(configFile, JSON.stringify({
      mcp: { servers: { zcode_documents: { enabled: true }, zcode_gdb: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer stale" }, enabled: true } } },
      permission: { allowedTools: allowedBefore },
    }));
    assert.equal(registerGdbServer({ home, ...bad, log: () => {} }), undefined, JSON.stringify(bad));
    const afterText = readFileSync(configFile, "utf8");
    const after = JSON.parse(afterText);
    assert.equal(after.mcp.servers[GDB_SERVER_NAME], undefined);
    assert.ok(after.mcp.servers.zcode_documents);
    assert.ok(!afterText.includes("http://127.0.0.1:1/mcp"), "失效的旧登记不能留下");
    assert.ok(!afterText.includes("Bearer stale"), "失效的旧令牌不能留下");
    assert.deepEqual(after.permission.allowedTools, ["Read", "mcp__zcode_documents__read_document"]);
  }

  // 坏配置一个字节都不动。
  const broken = "{broken";
  writeFileSync(configFile, broken);
  assert.equal(registerGdbServer({ home, nodeBin, engineDir, broker, log: () => {} }), undefined);
  assert.equal(readFileSync(configFile, "utf8"), broken);
});

let passed = 0;
try {
  for (const { name, body } of tests) {
    try {
      let timer;
      await Promise.race([
        body(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("这一组 15 秒没有跑完（卡住了？）")), 15_000);
        }),
      ]).finally(() => clearTimeout(timer));
      passed += 1;
    } catch (error) {
      console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
      rmSync(root, { recursive: true, force: true });
      process.exit(1);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`ok：${passed} 组协议 / 目标 / 沙箱 / 登记检查全部通过`);
