#!/usr/bin/env node
// 验证 GDB 专用文件沙箱的规则解析/路径判定（主机侧；Android 真机行为仍需设备验收）。
//
//   node tools/test-gdb-sandbox.mjs
//
// 编译同一份 gdb-sandbox-policy.h 成一个小 harness，用临时目录验证：
//   - 只允许规则里列的 realpath；秘密目录/工具家/其它项目/下载/外部路径拒绝；
//   - 前缀按目录边界判（workspace 不能匹配 workspace2）；软链先解析再判；
//   - 普通文件禁止写，只有 /dev/null 允许；exec 精确匹配目标；
//   - 规则缺失/格式错误/把 app-dir 或秘密目录祖先写进 allow-read 时 fail-closed。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const nativeSrc = join(root, "tools", "native");
const scratch = mkdtempSync(join(tmpdir(), "zcode-gdb-sandbox-"));
let passed = 0;
const test = (name, body) => {
  body();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};

const harness = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "gdb-sandbox-policy.h"

struct fake_proc { pid_t pid; pid_t tgid; int ppid; };
static struct fake_proc fake[128];
static int nfake;
static void fake_add(pid_t pid, pid_t tgid, int ppid) {
    if (nfake >= (int)(sizeof fake / sizeof fake[0])) return;
    fake[nfake].pid = pid; fake[nfake].tgid = tgid; fake[nfake].ppid = ppid; nfake++;
}
static pid_t fake_tgid(pid_t pid) {
    for (int i = 0; i < nfake; i++) if (fake[i].pid == pid) return fake[i].tgid;
    return -1;
}
static int fake_ppid(pid_t tgid) {
    for (int i = 0; i < nfake; i++) if (fake[i].pid == tgid && fake[i].tgid == tgid) return fake[i].ppid;
    return -1;
}

static void tgid_case(const char *label, const char *text) {
    pid_t value = -1;
    int ok = zc_gdb_parse_status_tgid(text, &value);
    printf("%s=%d/%d\n", label, ok, (int)value);
}

static int self_test_tgid(void) {
    tgid_case("name_only", "Name:\tTgid: 999\n");
    tgid_case("name_fake", "Name:\tTgid: 999\nTgid:\t4242\n");
    tgid_case("normal", "Name:\tworker\nTgid:\t123\n");
    tgid_case("missing", "Name:\tworker\n");
    tgid_case("zero", "Name:\tworker\nTgid:\t0\n");
    tgid_case("overflow", "Tgid:\t99999999999999999999\n");
    tgid_case("leading", "  Tgid:\t7\n");
    tgid_case("junk", "Tgid:\t77 extra\n");
    tgid_case("crlf", "Name:\tworker\nTgid:\t88\r\n");
    return 0;
}

static int self_test(void) {
    pid_t prev = 100;
    fake_add(100, 100, 0);
    fake_add(200, 200, 100);
    fake_add(201, 200, 0);
    fake_add(300, 300, 200);
    fake_add(400, 400, 500);
    fake_add(500, 500, 1);
    fake_add(600, 600, 601);
    fake_add(601, 601, 600);
    fake_add(101, 100, 0);
    for (int i = 1; i <= 33; i++) {
        pid_t p = (pid_t)(1000 + i);
        fake_add(p, p, (int)prev);
        prev = p;
    }
    printf("self_allow=%d self_deny=%d direct=%d grand=%d unrelated=%d cycle=%d unreadable=%d depth32=%d depth33=%d thread_child=%d thread_root_deny=%d thread_root_allow=%d\n",
        zc_gdb_is_descendant(100, 100, 1, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(100, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(200, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(300, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(400, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(600, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(700, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(1032, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(1033, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(201, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(101, 100, 0, fake_tgid, fake_ppid),
        zc_gdb_is_descendant(101, 100, 1, fake_tgid, fake_ppid));
    return 0;
}

int main(int argc, char **argv) {
    char buffer[65536];
    char error[256] = "";
    size_t length = 0;
    FILE *file;
    zc_gdb_policy_t policy;
    int ok;

    if (argc == 2 && strcmp(argv[1], "--self-test") == 0) return self_test();
    if (argc == 2 && strcmp(argv[1], "--self-test-tgid") == 0) return self_test_tgid();
    if (argc < 2) return 2;
    file = fopen(argv[1], "rb");
    if (!file) {
        printf("parse=0\n");
        return 0;
    }
    length = fread(buffer, 1, sizeof buffer, file);
    fclose(file);
    ok = zc_gdb_policy_parse(buffer, length, &policy, error, sizeof error);
    printf("parse=%d\n", ok);
    if (argc >= 3 && strcmp(argv[2], "valid") == 0) {
        printf("valid=%d\n", policy.valid);
        return 0;
    }
    if (!ok) {
        for (int i = 3; i < argc; i++) printf("%d\n", 0);
        return 0;
    }
    for (int i = 3; i < argc; i++) {
        char real[PATH_MAX];
        const char *path = realpath(argv[i], real) ? real : NULL;
        if (!path) { printf("0\n"); continue; }
        if (strcmp(argv[2], "read") == 0) printf("%d\n", zc_gdb_policy_allows_read(&policy, path));
        else if (strcmp(argv[2], "write") == 0) printf("%d\n", zc_gdb_policy_allows_write(&policy, path));
        else if (strcmp(argv[2], "exec") == 0) printf("%d\n", zc_gdb_policy_allows_exec(&policy, path));
        else return 3;
    }
    return 0;
}
`;

const source = join(scratch, "harness.c");
const binary = join(scratch, "harness");
writeFileSync(source, harness);
const compile = spawnSync("cc", ["-std=c11", "-I", nativeSrc, source, "-o", binary], { encoding: "utf8" });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);

function run(mode, ...paths) {
  const result = spawnSync(binary, [rulesPath, mode, ...paths], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.trim().split("\n").map((line) => line.trim());
}

function writeRules(text) {
  writeFileSync(rulesPath, text, "utf8");
}

const base = realpathSync(scratch);
const app = join(base, "app");
const files = join(app, "files");
const workspace = join(files, "workspace", "project");
const workspace2 = join(files, "workspace2");
const gdb = join(files, "gdb", "version");
const native = join(base, "native");
const targetDir = join(base, "targets");
const target = join(targetDir, "libhello.so");
const outside = join(base, "outside");
const secret = join(app, "shared_prefs", "secret.xml");
const cliHome = join(files, "cli-home", "ssh", "id_rsa");
const otherProject = join(files, "home", ".zcode", "projects", "other", "x");
const workspaceFile = join(workspace, "hello.c");
const workspace2File = join(workspace2, "hello.c");
const gdbData = join(gdb, "share", "gdb", "syscalls", "aarch64-linux.xml");
const nativeFile = join(native, "libzcgdb.so");
const outsideFile = join(outside, "secret.txt");
const linkToSecret = join(workspace, "link-out");

for (const dir of [workspace, workspace2, join(gdb, "share", "gdb", "syscalls"), join(gdb, "lib"),
  join(files, "cli-home", "ssh"), join(files, "home", ".zcode", "projects", "other"),
  join(app, "shared_prefs"), native, targetDir, outside]) {
  mkdirSync(dir, { recursive: true });
}
for (const file of [workspaceFile, workspace2File, gdbData, join(gdb, "lib", "libthread_db.so.1"),
  cliHome, otherProject, secret, nativeFile, target, outsideFile]) {
  writeFileSync(file, "fixture\n");
}
symlinkSync(secret, linkToSecret);

const config = `# test rules
version=1
app-dir=${app}
allow-read=${workspace}
allow-read=${gdb}
allow-read=${native}
allow-read=${target}
allow-exec=${target}
`;
let rulesPath = join(scratch, "rules.txt");
writeRules(config);

test("有效规则解析，读范围只覆盖 allowed realpath，秘密目录/下载/外部拒绝", () => {
  const out = run("read", workspaceFile, target, gdbData, nativeFile, secret, cliHome, otherProject,
    "/storage/emulated/0/Download/x", outsideFile, linkToSecret, workspace2File, join(workspace, "no-such"));
  assert.deepEqual(out, ["parse=1", "1", "1", "1", "1", "0", "0", "0", "0", "0", "0", "0", "0"]);
});

test("写：普通文件全部拒绝，只有 /dev/null 允许", () => {
  const out = run("write", workspaceFile, target, "/dev/null", "/dev/urandom");
  assert.deepEqual(out, ["parse=1", "0", "0", "1", "0"]);
});

test("执行：只精确放行 allow-exec 的目标，shell/工作区普通文件不放行", () => {
  const out = run("exec", target, "/bin/sh", "/system/bin/sh", workspaceFile);
  assert.deepEqual(out, ["parse=1", "1", "0", "0", "0"]);
});

test("规则缺失或为空：fail-closed", () => {
  writeRules("");
  assert.deepEqual(run("read", workspaceFile, target), ["parse=0", "0", "0"]);
  writeRules("version=1\napp-dir=" + app + "\n");
  assert.deepEqual(run("read", workspaceFile), ["parse=0", "0"]);
});

test("把 app-dir、files、秘密目录或它们的祖先写进 allow-read：配置作废", () => {
  for (const bad of [app, files, join(files, "cli-home"), join(files, "home")]) {
    writeRules(`version=1\napp-dir=${app}\nallow-read=${bad}\n`);
    assert.deepEqual(run("read", workspaceFile), ["parse=0", "0"], `不该接受 ${bad}`);
  }
});

test("未知键、相对路径、没有 allow-read：配置作废", () => {
  writeRules(`version=1\napp-dir=${app}\nallow-read=${workspace}\nunknown=x\n`);
  assert.deepEqual(run("read", workspaceFile), ["parse=0", "0"]);
  writeRules(`version=1\napp-dir=${app}\nallow-read=relative/path\n`);
  assert.deepEqual(run("read", workspaceFile), ["parse=0", "0"]);
  writeRules(`version=1\napp-dir=${app}\n`);
  assert.deepEqual(run("read", workspaceFile), ["parse=0", "0"]);
});

test("路径边界：workspace 不匹配 workspace2，软链先解析再判", () => {
  writeRules(config);
  const out = run("read", workspace2File, linkToSecret, workspaceFile);
  assert.deepEqual(out, ["parse=1", "0", "0", "1"]);
});

test("后代判定：直接子/孙/32层/线程通过，无关/环/读不到/33层拒绝", () => {
  const result = spawnSync(binary, ["--self-test"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.trim(),
    "self_allow=1 self_deny=0 direct=1 grand=1 unrelated=0 cycle=0 unreadable=0 depth32=1 depth33=0 thread_child=1 thread_root_deny=0 thread_root_allow=1");
});

test("exec 包装覆盖完整且 vfork 路径不用 realpath/calloc", () => {
  const source = readFileSync(join(nativeSrc, "gdb-sandbox.c"), "utf8");
  for (const name of ["execl", "execle", "execlp", "posix_spawn", "posix_spawnp", "fexecve", "execveat"]) {
    assert.ok(source.includes(`VIS int ${name}(`), `缺少 ${name} 包装`);
  }
  for (const name of ["LD_AUDIT", "LD_DEBUG", "ZCODE_GUARD_MODE", "ZCODE_GUARD_RULES"]) {
    assert.ok(source.includes(name), `环境过滤里没有体现 ${name}`);
  }
  const start = source.indexOf("static int env_forbidden");
  const end = source.indexOf(" * ptrace 包装", start);
  assert.ok(start > 0 && end > start, "找不到 exec 包装区");
  const region = source.slice(start, end);
  assert.equal(/realpath\s*\(/.test(region), false, "vfork 可达的 exec 路径不应调用 realpath");
  assert.equal(/calloc\s*\(/.test(region), false, "vfork 可达的 exec 路径不应调用 calloc");
});

test("Tgid 解析：只认行首 Tgid:，Name 里的 Tgid 字样不误匹配", () => {
  const result = spawnSync(binary, ["--self-test-tgid"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "name_only=0/-1",
    "name_fake=1/4242",
    "normal=1/123",
    "missing=0/-1",
    "zero=0/-1",
    "overflow=0/-1",
    "leading=0/-1",
    "junk=0/-1",
    "crlf=1/88",
  ]);
});

test("posix_spawn 主进程路径 fail-closed，当前 Linux GDB 不触达 file_actions", () => {
  const source = readFileSync(join(nativeSrc, "gdb-sandbox.c"), "utf8");
  assert.match(source, /static int exec_allowed_path\(const char \*path\) \{[\s\S]*?if \(getpid\(\) == g_main_pid\) return 0;/);
  assert.match(source, /static int spawn_checked[\s\S]*?if \(!exec_allowed_path\(path\)\) return EACCES;\n    environment = child_environment\(envp\);/);
  // GDB 18.1 的 Linux/Android 目标不调用 posix_spawn；唯一相关调用在 darwin-nat.c（Android 不编）。
});

rmSync(scratch, { recursive: true, force: true });
console.log(`ok：${passed} 组 GDB 沙箱规则检查全部通过`);
