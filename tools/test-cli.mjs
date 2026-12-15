// CLI 环境（1.6.7）：清单、开关与档位、随行技能、跑、管理接口、启动器和窄权限的纯逻辑。电脑上能测的部分都测；
// 真机上跑 glibc 程序的部分在 `npm run` 之外（要平板，见 docs/1.6.7 的实测节）。
//
//   node tools/test-cli.mjs
//
// 安装器（下载、解包、原子切换、互斥）单独在 tools/test-cli-install.mjs。
//
// 钉住的规矩：
//   - 模型手里只有 cli_list 和 cli_run；没有 cli_install，装、删、开关、换档只在「设置 → CLI」里由用户做
//   - 清单三个工具：libtv（只有开关）、python 和 ffmpeg（开关 + 两档）；下载地址是「官方 + 镜像」，镜像只是换来源，校验不变
//   - 老用户 1.6.6 的 libtv（注册表里没有 enabled / mode / skill）升级后照样开着、随行技能自动补上
//   - 停用是三层硬拦：cli_run、shell 函数、启动器（files/cli/.disabled/<名字> 存在就拦，退出码 126）
//   - 随行技能跟着「已装且开着」走：装好/打开 → 同步；停用/卸载 → 删掉并清 skillOverrides
//   - cli_run 的工作目录是当前工作区；工作区必须是 <App>/files/home/.zcode/workspace/ 下面正好一层，不合法就退回默认工作区
//   - 工具的环境只有白名单（不带 NODE_OPTIONS、令牌这些）；被信号杀死如实报 128+信号号，超时 124，内存超限 125
//   - 管理接口用独立的令牌；没有令牌就不接受请求；模型那一侧没有这个接口
//   - 启动器（ldlaunch.c）和窄权限方案（cli-policy.h）是 C 写的：在这里编成小程序直接问
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installShellFunctions } from "../engine/cli-tools.mjs";
import { respond } from "../engine/cli/http.mjs";
import { runTool, toolEnvironment, EXIT_TIMEOUT } from "../engine/cli/run.mjs";
import {
  callTool,
  CLI_TOOLS,
  listView,
  registerCliServer,
  settingsClearHome,
  settingsInstall,
  settingsRemove,
  settingsSetEnabled,
  settingsSetMode,
  settingsView,
  statusLine,
  toolDefinitions,
} from "../engine/cli/server.mjs";
import { CATALOG, catalogEntry, disabledFile, homeDir, installedTools, isDisabled, readRegistry, setDisabled, toolDir, writeRegistry } from "../engine/cli/state.mjs";
import { resolveWorkspace, workspaceOrDefault } from "../engine/cli/workspace.mjs";

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  return Promise.resolve()
    .then(body)
    .then(() => console.log(`  ok  ${name}`))
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    });
}

const sha = (text) => createHash("sha256").update(text).digest("hex");

const root = mkdtempSync(join(tmpdir(), "zc-cli-"));
const appDir = join(root, "app");
const cacheDir = join(root, "cache");
const nativeDir = join(root, "native");
const home = join(appDir, "files", "home");
const engineDir = fileURLToPath(new URL("../engine", import.meta.url));
const workspaces = join(home, ".zcode", "workspace");
const defaultWorkspace = join(workspaces, "default");
const otherWorkspace = join(workspaces, "ws-1a2b3c4d");
for (const dir of [
  join(appDir, "files", "run"), join(appDir, "files", "cli"), join(appDir, "files", "cli-home"), nativeDir,
  defaultWorkspace, otherWorkspace, join(home, ".zcode", "skills"), join(home, ".zcode", "cli"),
]) {
  mkdirSync(dir, { recursive: true });
}
const rulesFile = join(appDir, "files", "run", "guard-rules.json");
writeFileSync(rulesFile, '{"rw":["/"]}');

/** 往注册表里写一条「已装」记录，并真的把入口文件建出来。 */
function installFake(name, { version = "1.0.0", enabled, mode, withHome = true } = {}) {
  const entry = catalogEntry(name);
  const executable = entry ? entry.executable : `bin/${name}`;
  const file = join(toolDir(appDir, name), executable);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  if (withHome) mkdirSync(homeDir(appDir, name), { recursive: true });
  const registry = readRegistry(appDir);
  const record = { name, version, kind: "glibc", installedAt: "2026-12-01T00:00:00.000Z", executable, sha256: "0".repeat(64) };
  if (enabled !== undefined) record.enabled = enabled;
  if (mode !== undefined) record.mode = mode;
  registry[name] = record;
  writeRegistry(appDir, registry);
  return file;
}

function uninstallFake(name) {
  rmSync(toolDir(appDir, name), { recursive: true, force: true });
  rmSync(homeDir(appDir, name), { recursive: true, force: true });
  setDisabled(appDir, name, false);
  const registry = readRegistry(appDir);
  delete registry[name];
  writeRegistry(appDir, registry);
}

/** 每个用例从干净状态开始：一个工具都没装、随行技能和配置都没有。 */
function resetAll() {
  for (const name of ["libtv", "python", "ffmpeg", "demo"]) uninstallFake(name);
  rmSync(join(home, ".zcode", "skills"), { recursive: true, force: true });
  mkdirSync(join(home, ".zcode", "skills"), { recursive: true });
  rmSync(join(home, ".zcode", "cli", "config.json"), { force: true });
}

/** 假的启动器：把拿到的程序、参数、当前目录和环境原样打出来。 */
function fakeLauncher(lines) {
  writeFileSync(join(nativeDir, "libzccli.so"), ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(join(nativeDir, "libzccli.so"), 0o755);
}

/**
 * 启动器（ldlaunch.c）和窄权限方案（cli-policy.h）的纯逻辑——在电脑上编成一个小程序，一条一条地问。
 * 它的 main 跑不了（要 /proc/self/exe 在 /data/app 下面），所以把 main 换个名字带着、不调。
 * 要这台机器上的 C 编译器（cc）：编不出来是环境问题，直接报错，不要悄悄跳过。
 */
function nativeLogic() {
  const native = fileURLToPath(new URL("../tools/native/", import.meta.url));
  const source = join(root, "launcher-logic.c");
  const program = join(root, "launcher-logic");
  writeFileSync(source, [
    "/* 由 tools/test-cli.mjs 生成。电脑上验启动器和窄权限方案的纯逻辑；不跑启动器的 main。 */",
    "#define main launcher_main",
    '#include "ldlaunch.c"',
    "#undef main",
    "#include <stdio.h>",
    "#include <stdlib.h>",
    "static int host_resolve(const char *path, char *out, size_t capacity) {",
    "    char *resolved = realpath(path, out);",
    "    return resolved != NULL && strlen(resolved) < capacity;",
    "}",
    "static char *slurp(const char *path) {",
    "    FILE *file = fopen(path, \"rb\");",
    "    if (!file) return NULL;",
    "    fseek(file, 0, SEEK_END);",
    "    long size = ftell(file);",
    "    fseek(file, 0, SEEK_SET);",
    "    char *text = malloc((size_t)size + 1);",
    "    size_t got = fread(text, 1, (size_t)size, file);",
    "    fclose(file);",
    "    text[got] = 0;",
    "    return text;",
    "}",
    "int main(int argc, char **argv) {",
    "    if (argc < 3) return 64;",
    '    if (strcmp(argv[1], "keep") == 0) return keep_for_tool(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "name") == 0) return plain_name(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "split") == 0) {',
    "        char parent[PATH_MAX], leaf[256];",
    "        if (!split_parent(argv[2], parent, sizeof parent, leaf, sizeof leaf)) { printf(\"ERR\\n\"); return 0; }",
    "        printf(\"%s|%s\\n\", parent, leaf);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "shape") == 0) return project_dir_shape_ok(argv[2], argv[3]) ? 0 : 1;',
    '    if (strcmp(argv[1], "workspace") == 0) {',
    "        char project[PATH_MAX], real[PATH_MAX];",
    "        int state = resolve_project_dir(argv[2][0] ? argv[2] : NULL, argv[3], project, sizeof project, real, sizeof real);",
    "        printf(\"state=%d\\nproject=%s\\nreal=%s\\n\", state, project, real);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "place") == 0) {',
    "        printf(\"place=%d\\n\", program_place(argv[2], argv[3], argv[4], atoi(argv[5])));",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "disabled") == 0) return tool_is_disabled(argv[2], argv[3]) ? 0 : 1;',
    '    if (strcmp(argv[1], "sha") == 0) { char full[65]; zc_sha256_hex(argv[2], full); printf("%s\\n", full); return 0; }',
    '    if (strcmp(argv[1], "policy") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        int found = zc_cli_policy_tool(json, argv[3], &open, &close);",
    "        long memory = -1;",
    "        char deps[64] = \"\";",
    "        int user_base = 0, builds = 0;",
    "        char items[8][64];",
    "        int item_count = 0;",
    "        if (found) {",
    "            const char *value = zc_json_key(open, close, \"memoryMb\");",
    "            if (value) zc_json_long(value, close, &memory);",
    "            value = zc_json_key(open, close, \"deps\");",
    "            if (value) zc_json_string(value, close, deps, sizeof deps);",
    "            value = zc_json_key(open, close, \"userBase\");",
    "            if (value) { const char *cursor = zc_json_skip_space(value, close); user_base = cursor < close && strncmp(cursor, \"true\", 4) == 0; }",
    "            value = zc_json_key(open, close, \"builds\");",
    "            if (value) { const char *cursor = zc_json_skip_space(value, close); builds = cursor < close && strncmp(cursor, \"true\", 4) == 0; }",
    "            value = zc_json_key(open, close, \"passthrough\");",
    "            if (value) item_count = zc_json_string_array(value, close, &items[0][0], sizeof items[0], 8);",
    "        }",
    "        printf(\"policy=%d\\nmemory=%ld\\ndeps=%s\\nuserBase=%d\\nbuilds=%d\\n\", found, memory, deps[0] ? deps : \"-\", user_base, builds);",
    "        for (int i = 0; i < item_count; i++) printf(\"item=%s\\n\", items[i]);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "nested") == 0) {',
    "        char *json = slurp(argv[3]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        char items[8][64];",
    "        int item_count = 0;",
    "        if (zc_cli_policy_tool(json, argv[4], &open, &close)) {",
    "            const char *value = zc_json_key(open, close, \"passthrough\");",
    "            if (value) item_count = zc_json_string_array(value, close, &items[0][0], sizeof items[0], 8);",
    "        }",
    "        free(json);",
    "        return passthrough_for_tool(argv[2], (const char (*)[64])items, item_count) ? 0 : 1;",
    "    }",
    '    if (strcmp(argv[1], "cache") == 0) {',
    "        char dir[PATH_MAX], deps[PATH_MAX];",
    "        int ok = ensure_project_cache(argv[2], argv[3], dir, sizeof dir) && zc_project_deps(argv[2], argv[3], \"py-ext\", deps, sizeof deps);",
    "        if (!ok) { printf(\"ERR\\n\"); return 0; }",
    "        char marker[PATH_MAX];",
    "        snprintf(marker, sizeof marker, \"%s/project\", dir);",
    "        char *content = slurp(marker);",
    "        printf(\"dir=%s\\ndeps=%s\\nproject=%s\\n\", dir, deps, content ? content : \"\");",
    "        free(content);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "plan") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        static zc_cli_plan plan;",
    "        const char *why = \"\";",
    "        int ok = zc_cli_narrow_plan(json, argv[3], argv[4][0] ? argv[4] : NULL, argv[5], argv[6], argv + 7, argc - 7, host_resolve, &plan, &why);",
    "        printf(\"ok=%d\\nwhy=%s\\n\", ok, why);",
    "        if (ok) {",
    "            printf(\"tool=%s\\nworkspace=%s\\ndeps=%s\\ntool_dir=%s\\ntmp=%s\\n\", plan.tool, plan.workspace, plan.deps, plan.tool_dir, plan.tmp);",
    "            for (int i = 0; i < plan.nrw; i++) printf(\"rw=%s\\n\", plan.rw[i]);",
    "            for (int i = 0; i < plan.nro; i++) printf(\"ro=%s\\n\", plan.ro[i]);",
    "            static char ancestors[96][PATH_MAX];",
    "            int count = 0;",
    "            zc_cli_plan_ancestors(&plan, ancestors, 96, &count);",
    "            for (int i = 0; i < count; i++) printf(\"anc=%s\\n\", ancestors[i]);",
    "        }",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "reserve") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        if (!zc_cli_policy_tool(json, argv[3], &open, &close)) { free(json); printf(\"reserve=ERR\\n\"); return 0; }",
    "        printf(\"reserve=%ld\\n\", zc_cli_reserve_kb(open, close, atol(argv[4])));",
    "        free(json);",
    "        return 0;",
    "    }",
    "    return 65;",
    "}",
    "",
  ].join("\n"));
  const built = spawnSync("cc", ["-std=gnu11", "-O2", "-Wall", "-Wextra", `-I${native}`, source, "-o", program], { encoding: "utf8" });
  if (built.error) throw new Error(`找不到 C 编译器 cc，编不出启动器的逻辑测试：${built.error.message}`);
  assert.equal(built.status, 0, `编不出启动器的逻辑测试：\n${built.stderr}`);
  assert.equal(built.stderr, "", `编启动器有警告：\n${built.stderr}`);
  const ask = (...args) => {
    const result = spawnSync(program, args.map(String), { encoding: "utf8" });
    assert.ok(result.status === 0 || result.status === 1, `问原生逻辑 ${args.join(" ")} 没答上来：${result.stderr}`);
    return result;
  };
  const parse = (stdout) => {
    const out = {};
    for (const line of stdout.split("\n")) {
      const at = line.indexOf("=");
      if (at < 0) continue;
      const key = line.slice(0, at), value = line.slice(at + 1);
      if (key === "rw" || key === "ro" || key === "anc" || key === "item") (out[key] ||= []).push(value);
      else out[key] = value;
    }
    return out;
  };
  return {
    keeps: (entry) => ask("keep", entry).status === 0,
    nameOk: (name) => ask("name", name).status === 0,
    split: (path) => ask("split", path).stdout.trim(),
    shapeOk: (raw, dataDir) => ask("shape", raw, dataDir).status === 0,
    workspace: (given, dataDir) => parse(ask("workspace", given ?? "", dataDir).stdout),
    place: (program, tools, workspace, builds) => Number(parse(ask("place", program, tools, workspace, builds ? 1 : 0).stdout).place),
    nestedKeeps: (entry, jsonFile, tool) => ask("nested", entry, jsonFile, tool).status === 0,
    reserve: (jsonFile, tool, totalKb) => parse(ask("reserve", jsonFile, tool, String(totalKb)).stdout).reserve,
    disabled: (tools, name) => ask("disabled", tools, name).status === 0,
    sha: (text) => ask("sha", text).stdout.trim(),
    policy: (jsonFile, tool) => parse(ask("policy", jsonFile, tool).stdout),
    cache: (projectsRoot, raw) => parse(ask("cache", projectsRoot, raw).stdout),
    plan: (jsonFile, tool, project, cliRoot, cliHome, baseRo) => parse(ask("plan", jsonFile, tool, project ?? "", cliRoot, cliHome, ...baseRo).stdout),
  };
}

const ADMIN = "a".repeat(64);
const adminHeaders = { authorization: `Bearer ${ADMIN}` };
const context = () => ({ appDir, engineDir, nativeDir, cacheDir, log: () => {} });

/** 窄权限方案测试用的一棵目录树（和真机上的形状一样：App 目录、工作区、项目依赖、引擎、工具目录和家）。只建一次。 */
let narrowTree = null;
function narrowFixture() {
  if (narrowTree) return narrowTree;
  // 临时目录在 macOS 上是 /var → /private/var 的链接；规则里的路径和护栏解析出来的真实路径要同一种写法（真机上引擎写规则时也解析过）。
  mkdirSync(join(root, "narrow-app"), { recursive: true });
  const dataDir = realpathSync(join(root, "narrow-app"));
  const wsRoot = join(dataDir, "files/home/.zcode/workspace");
  const projects = join(dataDir, "files/home/.zcode/projects");
  const engine = join(dataDir, "files/engine/v1");
  const cliRoot = join(dataDir, "files/cli");
  const cliHome = join(dataDir, "files/cli-home");
  const ws = join(wsRoot, "ws-1");
  mkdirSync(ws, { recursive: true });
  mkdirSync(join(wsRoot, "ws-2"), { recursive: true });
  mkdirSync(join(engine, "glibc"), { recursive: true });
  const elsewhere = realpathSync(join(root, "elsewhere"));
  mkdirSync(elsewhere, { recursive: true });
  symlinkSync(elsewhere, join(wsRoot, "ws-escape"));
  const file = join(root, "narrow.json");
  writeFileSync(file, JSON.stringify({
    cliPolicy: {
      appDir: dataDir, workspaceRoot: wsRoot, defaultWorkspace: join(wsRoot, "default"), projectsRoot: projects,
      glibcDir: join(engine, "glibc"), certsDir: join(engine, "cli-certs"),
      tools: { libtv: { memoryMb: 128 }, python: { deps: "py-ext", memoryMb: 256, userBase: true }, ffmpeg: { deps: "ffmpeg-cache", memoryMb: 512 } },
    },
  }));
  const baseRo = [
    "/system", "/vendor", "/product", "/odm", "/oem", "/apex", "/data/app", "/proc", "/dev",
    join(dataDir, "files/engine"), join(dataDir, "files/bin"), join(dataDir, "files/run"), join(dataDir, "files/logs"),
    join(dataDir, "shared_prefs"), join(dataDir, "databases"), cliRoot, cliHome,
  ];
  narrowTree = { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, file, baseRo };
  return narrowTree;
}

async function main() {
  let logic;

  await test("清单：四个工具，字段齐全；python / ffmpeg 有两档和内存上限，libtv / curl 只有开关", () => {
    assert.deepEqual(CATALOG.map((entry) => entry.name), ["libtv", "python", "ffmpeg", "curl", "rust"]);
    for (const entry of CATALOG) {
      assert.ok(entry.displayName && entry.description && entry.skill && entry.executable, `${entry.name} 缺字段`);
      assert.ok(/^[0-9a-f]{64}$/.test(entry.sha256), `${entry.name} 的 sha256 不对`);
      assert.ok(entry.bytes > 0 && entry.installedBytes > 0 && (entry.memoryMb > 0 || entry.memoryPercent > 0), `${entry.name} 的体积或内存预留不对`);
      assert.equal(entry.kind, "glibc");
      const entryUrls = entry.packages ? entry.packages.flatMap((pkg) => pkg.urls) : entry.urls;
      assert.ok(entryUrls.length >= 1 && entryUrls.every((u) => u.startsWith("https://")), `${entry.name} 的下载地址不对`);
      assert.equal(typeof entry.hasAuth, "boolean");
    }
    assert.equal(catalogEntry("libtv").modes, null);
    assert.deepEqual(catalogEntry("python").modes, ["necessary", "heavy"]);
    assert.equal(catalogEntry("python").defaultMode, "necessary");
    assert.equal(catalogEntry("python").rssLimitKb, 1_048_576);
    assert.equal(catalogEntry("ffmpeg").rssLimitKb, 1_572_864);
    assert.equal(catalogEntry("libtv").rssLimitKb, null);
    assert.equal(catalogEntry("python").userBase, true);
    assert.equal(catalogEntry("python").depsSubdir, "py-ext");
    assert.equal(catalogEntry("ffmpeg").depsSubdir, "ffmpeg-cache");
    // curl（1.6.8）：设备上直接从 Debian 官方归档 + 国内镜像站下 28 个 .deb（27 个二进制包 + base-files 取许可全文），
    // 不自己托管；每个包 3 个来源（官方归档、阿里云、华为云）、自己的字节数、sha256 和「取哪几个文件」。
    // 只有开关、没有看门狗、没有项目依赖目录；没装或停用时命令行回落系统 curl。
    const curl = catalogEntry("curl");
    assert.equal(curl.modes, null);
    assert.equal(curl.rssLimitKb, null);
    assert.equal(curl.depsSubdir, undefined);
    assert.equal(curl.memoryMb, 64);
    assert.equal(curl.archive, "deb-pick");
    assert.equal(curl.executable, "bin/curl");
    assert.equal(curl.systemFallback, "/system/bin/curl");
    assert.equal(curl.packages.length, 28);
    let packageBytes = 0;
    for (const pkg of curl.packages) {
      packageBytes += pkg.bytes;
      assert.ok(/^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 的 sha256 不对`);
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
      assert.equal(pkg.urls.length, 3, `${pkg.file} 应当有 3 个来源`);
      const security = pkg.file.includes("/updates/");
      assert.ok(pkg.urls[0].startsWith(security ? "https://archive.debian.org/debian-security/" : "https://archive.debian.org/debian/"), `${pkg.file} 的第一个来源应是 Debian 官方归档`);
      assert.ok(pkg.urls[1].includes("mirrors.aliyun.com/debian-archive/"), `${pkg.file} 的第二个来源应是阿里云镜像`);
      assert.ok(pkg.urls[2].includes("mirrors.huaweicloud.com/debian-archive/"), `${pkg.file} 的第三个来源应是华为云镜像`);
      for (const u of pkg.urls) assert.ok(u.endsWith(`/${pkg.file}`), `${pkg.file} 的地址形状不对：${u}`);
    }
    assert.equal(packageBytes, curl.bytes);
    assert.equal(curl.packages.filter((pkg) => pkg.file.includes("base-files")).length, 1, "要带一个 base-files 取通用许可全文");
    // rust（1.6.8）：官方合并安装包只取三个组件；入口是包装程序；会编译（放行工作区里编出来的程序）；嵌套启动透传 8 个前缀。
    const rust = catalogEntry("rust");
    assert.equal(rust.modes, null);
    assert.equal(rust.memoryPercent, 18);
    assert.equal(rust.memoryMb, undefined);
    assert.equal(rust.rssLimitKb, 3_145_728);
    assert.equal(rust.depsSubdir, "rust-cache");
    assert.equal(rust.builds, true);
    assert.equal(rust.support, "rust-support");
    assert.equal(rust.executable, "bin/cargo-shim");
    assert.deepEqual(rust.programs, { rustc: "bin/rustc-shim", cargo: "bin/cargo-shim" });
    assert.equal(rust.passthrough.length, 8);
    for (const prefix of ["CARGO", "RUST", "OUT_DIR"]) assert.ok(rust.passthrough.includes(prefix), `passthrough 少了 ${prefix}`);
    assert.deepEqual(rust.pick.map((rule) => rule.subtree), ["rustc", "rust-std-aarch64-unknown-linux-gnu/lib", "cargo"]);
  });

  await test("清单：GitHub 的两个工具各带镜像地址（镜像站 + 官方地址）；libtv 是国内静态站，不带", () => {
    for (const name of ["python", "ffmpeg"]) {
      const entry = catalogEntry(name);
      assert.equal(entry.urls.length, 3, `${name} 应当是官方 + 两个镜像`);
      for (const mirror of entry.urls.slice(1)) {
        assert.ok(mirror.endsWith(entry.urls[0]), `${name} 的镜像地址不是「镜像站 + 官方地址」：${mirror}`);
        assert.ok(/^https:\/\/[^/]+\/https:\/\/github\.com\//.test(mirror), `${name} 的镜像地址形状不对：${mirror}`);
      }
    }
    assert.equal(catalogEntry("libtv").urls.length, 1);
  });

  await test("模型手里只有 cli_list 和 cli_run：没有 cli_install，说明里带着已装工具的开关和档位", () => {
    resetAll();
    installFake("libtv");                              // 老用户的记录：没有 enabled / mode / skill
    installFake("python", { mode: "heavy" });
    installFake("ffmpeg", { enabled: false });
    assert.deepEqual(CLI_TOOLS, ["cli_list", "cli_run"]);
    const tools = toolDefinitions(appDir);
    assert.deepEqual(tools.map((tool) => tool.name), ["cli_list", "cli_run"]);
    for (const tool of tools) {
      assert.equal(tool._meta["anthropic/alwaysLoad"], true, `${tool.name} 该带 alwaysLoad`);
      assert.ok(tool.description.includes("【已装工具状态】"), `${tool.name} 的说明里没有已装工具状态`);
      assert.equal(tool.description.includes("cli_install"), false, `${tool.name} 的说明里还在说 cli_install`);
    }
    const status = statusLine(appDir);
    assert.match(status, /libtv：已启用/);
    assert.match(status, /Python（外置）：已启用（当前档位：大活优先/);
    assert.match(status, /ffmpeg：已停用/);
    assert.match(tools[0].description, /没有安装或删除工具/);
    assert.match(tools[0].description, /不要主动劝/);
  });

  await test("老用户 1.6.6 的 libtv（记录里没有 enabled / mode / skill）升级后照样开着、随行技能是 cli-libtv", () => {
    resetAll();
    installFake("libtv");
    const before = readFileSync(join(appDir, "files", "cli", "registry.json"), "utf8");
    const [tool] = installedTools(appDir);
    assert.equal(tool.name, "libtv");
    assert.equal(tool.enabled, true);
    assert.equal(tool.mode, null);
    assert.equal(tool.skill, "cli-libtv");
    assert.equal(tool.broken, false);
    assert.equal(readFileSync(join(appDir, "files", "cli", "registry.json"), "utf8"), before, "读的时候不该重写注册表");
  });

  await test("listView：已装的带开关和档位，能装的是清单里还没装的；提示只说「设置 → CLI」", () => {
    resetAll();
    installFake("libtv");
    const view = listView(appDir);
    assert.deepEqual(view.installed.map((tool) => tool.name), ["libtv"]);
    assert.deepEqual(view.available.map((tool) => tool.name), ["python", "ffmpeg", "curl", "rust"]);
    assert.match(view.hint, /设置 → CLI/);
    assert.equal(view.hint.includes("cli_install"), false);
  });

  await test("callTool：cli_list 给清单；cli_run 没装回 127、停用回 126，都说人话；cli_install 和别的名字不认", async () => {
    resetAll();
    installFake("libtv");
    const listed = await callTool("cli_list", {}, context());
    assert.equal(listed.content[0].type, "text");
    assert.deepEqual(JSON.parse(listed.content[0].text).installed.map((tool) => tool.name), ["libtv"]);
    const missing = await callTool("cli_run", { name: "python", args: ["--version"] }, context());
    assert.match(missing.content[0].text, /没有装「python」/);
    assert.match(missing.content[0].text, /设置 → CLI/);
    assert.equal(missing.content[0].text.includes("cli_install"), false, "还在让模型调 cli_install");
    installFake("ffmpeg", { enabled: false });
    const disabled = await callTool("cli_run", { name: "ffmpeg", args: ["-version"] }, context());
    assert.match(disabled.content[0].text, /退出码 126/);
    assert.match(disabled.content[0].text, /被停用/);
    assert.equal(await callTool("cli_install", { name: "libtv" }, context()), undefined);
    assert.equal(await callTool("cli_remove", { name: "libtv" }, context()), undefined);
  });

  await test("工作区：必须是 <App>/files/home/.zcode/workspace/ 下面正好一层；files/home、根、更深、软链逃逸都不算", () => {
    const real = (path) => realpathSync(path);
    assert.deepEqual(resolveWorkspace(appDir, defaultWorkspace), { raw: defaultWorkspace, dir: real(defaultWorkspace) });
    assert.deepEqual(resolveWorkspace(appDir, otherWorkspace), { raw: otherWorkspace, dir: real(otherWorkspace) });
    const escape = join(workspaces, "ws-escape");
    mkdirSync(join(root, "elsewhere"), { recursive: true });
    symlinkSync(join(root, "elsewhere"), escape);
    for (const bad of [
      home, workspaces, join(workspaces, "ws-1a2b3c4d", "sub"), join(appDir, "files"), "/", "/data/local/tmp", "",
      "relative/path", join(workspaces, "nope"), join(workspaces, "..", ".."), escape,
    ]) {
      assert.equal(resolveWorkspace(appDir, bad), null, `${bad} 不该算工作区`);
    }
    assert.deepEqual(workspaceOrDefault(appDir, home), { raw: defaultWorkspace, dir: real(defaultWorkspace) });
    assert.deepEqual(workspaceOrDefault(appDir, undefined), { raw: defaultWorkspace, dir: real(defaultWorkspace) });
  });

  await test("跑：工作目录是当前工作区，环境只有白名单（不带 NODE_OPTIONS、令牌），ZCODE_PROJECT_DIR 给的是原始写法", async () => {
    resetAll();
    installFake("libtv");
    // PATH 只有 /system/bin（白名单的规矩），测试机上没有；env 和 sort 用绝对路径。
    fakeLauncher(['echo "pwd=$(pwd)"', 'echo "project=$ZCODE_PROJECT_DIR"', 'echo "program=$1"', 'echo "arg=$2"', "/usr/bin/env | /usr/bin/sort"]);
    const base = {
      ...process.env,
      NODE_OPTIONS: "--require /evil.js",
      ZCODE_SERVER_AUTH_TOKEN: "secret-token",
      ZCODE_GUARD_MODE: "observe",
      PYTHONPATH: "/evil",
    };
    const result = await runTool("libtv", ["--version"], { appDir, engineDir, nativeDir, env: base, workspace: { raw: otherWorkspace, dir: realpathSync(otherWorkspace) }, log: () => {} });
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.split("\n");
    assert.equal(lines[0], `pwd=${realpathSync(otherWorkspace)}`);
    assert.equal(lines[1], `project=${otherWorkspace}`);
    assert.equal(lines[2], `program=${join(toolDir(appDir, "libtv"), "bin", "libtv")}`);
    assert.equal(lines[3], "arg=--version");
    const env = Object.fromEntries(lines.slice(4).filter(Boolean).map((line) => { const at = line.indexOf("="); return [line.slice(0, at), line.slice(at + 1)]; }));
    assert.equal("NODE_OPTIONS" in env, false);
    assert.equal("ZCODE_SERVER_AUTH_TOKEN" in env, false);
    assert.equal("ZCODE_GUARD_MODE" in env, false);
    assert.equal("PYTHONPATH" in env, false);
    assert.equal(env.PATH, "/system/bin:/system/xbin");
    assert.equal(env.HOME, homeDir(appDir, "libtv"));
    assert.equal(env.ZCODE_CLI_GLIBC, join(engineDir, "glibc"));
    assert.equal(env.ZCODE_GUARD_RULES, rulesFile);
    assert.equal(env.ZCODE_CLI_TOOLS, join(appDir, "files", "cli"));
  });

  await test("跑：不传工作区时按环境里的 ZCODE_PROJECT_DIR 认定，不合法就用默认工作区", async () => {
    fakeLauncher(['echo "pwd=$(pwd)"', 'echo "project=$ZCODE_PROJECT_DIR"']);
    const good = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: { ...process.env, ZCODE_PROJECT_DIR: otherWorkspace } });
    assert.equal(good.stdout.split("\n")[0], `pwd=${realpathSync(otherWorkspace)}`);
    const bad = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: { ...process.env, ZCODE_PROJECT_DIR: home } });
    assert.equal(bad.stdout.split("\n")[0], `pwd=${realpathSync(defaultWorkspace)}`);
    assert.equal(bad.stdout.split("\n")[1], `project=${defaultWorkspace}`);
  });

  await test("跑：被信号杀死如实报 128+信号号并写明是哪个信号（不折成 126）；超时是 124 并把整个进程组带走", async () => {
    fakeLauncher(["kill -SEGV $$"]);
    const crashed = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: process.env });
    assert.equal(crashed.code, 128 + 11, `被 SIGSEGV 杀死应当是 139，实际 ${crashed.code}`);
    assert.equal(crashed.signal, "SIGSEGV");
    assert.match(crashed.stderr, /被信号 SIGSEGV 终止/);

    const pidFile = join(root, "grandchild.pid");
    fakeLauncher(["/bin/sleep 300 &", `echo $! > ${JSON.stringify(pidFile)}`, "/bin/sleep 300"]);
    const timedOut = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: process.env, timeoutMs: 1_000 });
    assert.equal(timedOut.timedOut, true);
    assert.equal(timedOut.code, EXIT_TIMEOUT);
    assert.match(timedOut.stderr, /超过 1 秒/);
    assert.equal(/进程组.*还在/.test(timedOut.stderr), false, `进程组没杀干净：${timedOut.stderr}`);
    const grandchild = Number(readFileSync(pidFile, "utf8").trim());
    let alive = true;
    try {
      process.kill(grandchild, 0);
    } catch {
      alive = false;
    }
    assert.equal(alive, false, "工具起的子进程还活着");
  });

  await test("跑：规则文件不在就不跑（工具不能不带护栏）；安装记录里的入口不见了也不跑", async () => {
    const saved = readFileSync(rulesFile, "utf8");
    rmSync(rulesFile);
    try {
      const noRules = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: process.env });
      assert.equal(noRules.code, 127);
      assert.match(noRules.stderr, /规则文件还没写出来/);
    } finally {
      writeFileSync(rulesFile, saved);
    }
    rmSync(join(toolDir(appDir, "libtv"), "bin", "libtv"));
    const gone = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: process.env });
    assert.equal(gone.code, 127);
    assert.match(gone.stderr, /程序文件不见了/);
  });

  await test("启动器（原生）：给工具的环境是白名单；cli_run 给的变量都在这份白名单里", () => {
    logic = nativeLogic();
    for (const entry of [
      "PATH=/system/bin", "HOME=/h", "TMPDIR=/t", "PWD=/w", "SHELL=/bin/sh", "USER=u", "LOGNAME=u", "TERM=xterm",
      "LANG=zh_CN.UTF-8", "LC_ALL=C", "LC_NUMERIC=1", "TZ=Asia/Shanghai", "ANDROID_ROOT=/system", "ANDROID_DATA=/data",
      "HTTP_PROXY=http://p:1", "HTTPS_PROXY=http://p:1", "NO_PROXY=localhost", "ALL_PROXY=socks://p:1",
      "http_proxy=http://p:1", "https_proxy=http://p:1", "no_proxy=localhost", "all_proxy=socks://p:1",
      "ZC_DNS=223.5.5.5",
      "ZCODE_P26_APP_DIR=/a", "ZCODE_ENGINE_DIR=/e", "ZCODE_NATIVE_DIR=/n", "ZCODE_PROJECT_DIR=/w",
      "ZCODE_CLI_GLIBC=/g", "ZCODE_CLI_TOOLS=/c", "ZCODE_CLI_HOME=/h", "ZCODE_GUARD_RULES=/r",
    ]) {
      assert.equal(logic.keeps(entry), true, `${entry} 该留给工具，启动器的白名单里没有它`);
    }
    for (const entry of [
      "LD_PRELOAD=/evil.so", "LD_LIBRARY_PATH=/evil", "LD_AUDIT=/evil.so", "GLIBC_TUNABLES=glibc.malloc.check=1",
      "GCONV_PATH=/evil", "LOCPATH=/evil", "NLSPATH=/evil/%N", "NODE_OPTIONS=--require /evil.js", "PYTHONPATH=/evil",
      "NODE_EXTRA_CA_CERTS=/c/ca.pem", "PYTHONUSERBASE=/evil", "SSL_CERT_FILE=/evil", "ZCODE_CLI_TOOL=python",
      "ZCODE_SERVER_AUTH_TOKEN=t", "ZCODE_ADBW_KEYVAULT=x", "ZCODE_GUARD_MODE=observe", "ZC_OPEN_REDIRECT=/a|/b",
      "IFS=x", "NOTHING", "PATHLIKE=/x", "HOMEDIR=/x", "TERMINAL=x", "ZC_DNSX=1", "LC_=x", "ZCODE_=x",
    ]) {
      assert.equal(logic.keeps(entry), false, `${entry} 不该带给工具，启动器的白名单里有它`);
    }
    const env = toolEnvironment({ appDir, engineDir, nativeDir, name: "libtv", base: { ...process.env, LANG: "C.UTF-8", TZ: "Asia/Shanghai", TMPDIR: "/tmp/x", ZC_DNS: "1.1.1.1", HTTPS_PROXY: "http://p:1", no_proxy: "localhost" }, workspaceRaw: otherWorkspace });
    assert.equal(Object.keys(env).length >= 12, true, "这一条要测的那几个变量没给全，测不到");
    for (const [key, value] of Object.entries(env)) {
      assert.equal(logic.keeps(`${key}=${value}`), true, `cli_run 给了 ${key}，可启动器的白名单不留它`);
    }
    for (const name of ["libtv", "a", "a.b", "a-b_c"]) assert.equal(logic.nameOk(name), true, `工具名 ${name} 该认`);
    for (const name of ["", ".", "..", "a/b", "../x", "/x"]) assert.equal(logic.nameOk(name), false, `工具名 ${name} 不该认`);
    assert.equal(logic.split("/data/data/pkg/files/cli-home/libtv"), "/data/data/pkg/files/cli-home|libtv");
    assert.equal(logic.split("/data/user/0/pkg/files/cli-home/libtv/"), "/data/user/0/pkg/files/cli-home|libtv");
    assert.equal(logic.split("/x"), "/|x");
    for (const path of ["x", "/", ""]) assert.equal(logic.split(path), "ERR", `${JSON.stringify(path)} 该切不开`);
  });

  await test("启动器（原生）：当前工作区的写法只认 <App>/files/home/.zcode/workspace/ 下面正好一层，App 目录的两种写法都认", () => {
    const data = "/data/data/pkg", other = "/data/user/0/pkg";
    const ok = (raw) => logic.shapeOk(raw, data);
    assert.equal(ok(`${data}/files/home/.zcode/workspace/default`), true);
    assert.equal(ok(`${data}/files/home/.zcode/workspace/ws-1a2b`), true);
    assert.equal(ok(`${other}/files/home/.zcode/workspace/ws-1a2b`), true, "上游给命令行的 /data/user/0/… 写法也该认（1.6.7 只认 /data/data/…，那条路静默退回默认工作区）");
    for (const bad of [
      "", `${data}/files/home`, `${data}/files/home/.zcode`, `${data}/files/home/.zcode/workspace`, `${data}/files/home/.zcode/workspace/`,
      `${data}/files/home/.zcode/workspace/ws-1/sub`, `${data}/files/home/.zcode/workspace/..`, `${data}/files/home/.zcode/workspace/../..`,
      "/", "/data/local/tmp", "/data/user/0/other/files/home/.zcode/workspace/default", "/data/user/x/pkg/files/home/.zcode/workspace/default",
      "/data/user/0/files/home/.zcode/workspace/default", "files/home/.zcode/workspace/default",
    ]) {
      assert.equal(ok(bad), false, `${bad} 不该算工作区`);
    }
  });

  await test("启动器（原生）：工作区怎么定——没设用默认；设了必须是 workspace 下面正好一层、已经存在的目录；不对就拒绝（不再静默退回）", () => {
    mkdirSync(join(root, "ws-app", "files/home/.zcode/workspace", "ws-a", "sub"), { recursive: true });
    mkdirSync(join(root, "outside"), { recursive: true });
    const dataDir = realpathSync(join(root, "ws-app"));   // 临时目录在 macOS 上是 /var → /private/var 的链接；后面的路径都按解析后的写
    const wsRoot = join(dataDir, "files/home/.zcode/workspace");
    symlinkSync(join(wsRoot, "ws-a"), join(wsRoot, "ws-link"));   // 指回工作区里的目录：真实路径还是 ws-a，该认
    symlinkSync(join(root, "outside"), join(wsRoot, "ws-out"));   // 指向工作区外面：该拒
    const unset = logic.workspace("", dataDir);
    assert.equal(unset.state, "0");
    assert.equal(unset.project, join(wsRoot, "default"));
    const good = logic.workspace(join(wsRoot, "ws-a"), dataDir);
    assert.equal(good.state, "1");
    assert.equal(good.project, join(wsRoot, "ws-a"), "原样保留（项目依赖目录的哈希按原始写法算）");
    assert.equal(good.real, join(wsRoot, "ws-a"));
    const viaLink = logic.workspace(join(wsRoot, "ws-link"), dataDir);
    assert.equal(viaLink.state, "1");
    assert.equal(viaLink.real, join(wsRoot, "ws-a"), "经链接进来：真实路径按解析后的算");
    for (const bad of [join(wsRoot, "ws-b"), join(wsRoot, "ws-a", "sub"), wsRoot, dataDir, "/", join(dataDir, "files/home"), join(wsRoot, "ws-out"), join(wsRoot, "ws-a", "..")]) {
      assert.equal(logic.workspace(bad, dataDir).state, "-1", `${bad} 不该算工作区`);
    }
  });

  await test("启动器（原生）：程序只能在已装的工具目录里，或者（只对会编译的工具）当前工作区里", () => {
    const tools = "/data/data/pkg/files/cli", ws = "/data/data/pkg/files/home/.zcode/workspace/ws-a";
    assert.equal(logic.place(`${tools}/rust/bin/rustc`, tools, ws, true), 0);
    assert.equal(logic.place(`${tools}/rust/bin/rustc`, tools, ws, false), 0);
    assert.equal(logic.place(`${ws}/target/debug/hello`, tools, ws, true), 1);
    assert.equal(logic.place(`${ws}/target/debug/hello`, tools, ws, false), -1, "不会编译的工具不能跑工作区里的程序");
    for (const bad of [ws, `${ws}-other/x`, `${ws}/../ws-b/x`, "/data/data/pkg/files/engine/x", "/sdcard/Download/x", `${tools}x/y`, tools]) {
      assert.equal(logic.place(bad, tools, ws, true), -1, `${bad} 不该运行`);
    }
  });

  await test("启动器（原生）：嵌套启动只透传这个工具的 passthrough 里点名的前缀", () => {
    const file = join(root, "passthrough.json");
    writeFileSync(file, JSON.stringify({
      cliPolicy: {
        tools: {
          rust: { memoryMb: 2048, builds: true, passthrough: ["CARGO_", "RUST", "OUT_DIR", "LD_LIBRARY_PATH"] },
          libtv: { memoryMb: 128 },
          tooMany: { memoryMb: 1, passthrough: ["A", "B", "C", "D", "E", "F", "G", "H", "I"] },
          notArray: { memoryMb: 1, passthrough: "CARGO_" },
        },
      },
    }));
    for (const kept of ["CARGO_HOME=/x", "CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=/x", "RUSTFLAGS=-C x", "RUSTC=/x/rustc", "OUT_DIR=/x", "LD_LIBRARY_PATH=/x", "OUT_DIRX=1"]) {
      assert.equal(logic.nestedKeeps(kept, file, "rust"), true, `${kept} 该透传`);
    }
    for (const dropped of ["PATH=/x", "LD_PRELOAD=/x", "NODE_OPTIONS=--x", "ZCODE_GUARD_MODE=observe", "HOME=/x", "SECRET=1", "CARGO=x"]) {
      assert.equal(logic.nestedKeeps(dropped, file, "rust"), false, `${dropped} 不该透传`);
    }
    assert.equal(logic.nestedKeeps("CARGO_HOME=/x", file, "libtv"), false, "没点名的工具一项都不透传");
    assert.equal(logic.nestedKeeps("A=1", file, "tooMany"), false, "超过 8 项的数组宁可当没有");
    assert.equal(logic.nestedKeeps("CARGO_HOME=/x", file, "notArray"), false, "不是数组的当没有");
    const policy = logic.policy(file, "rust");
    assert.equal(policy.builds, "1");
    assert.deepEqual(policy.item, ["CARGO_", "RUST", "OUT_DIR", "LD_LIBRARY_PATH"]);
    assert.equal(logic.policy(file, "libtv").builds, "0");
  });

  await test("启动器（原生）：启动前预留多少内存——给了 memoryPercent 按总内存的百分比，否则按 memoryMb；都没有就认不出", () => {
    const file = join(root, "reserve.json");
    writeFileSync(file, JSON.stringify({
      cliPolicy: {
        tools: {
          fixed: { memoryMb: 256 },
          percent: { memoryPercent: 18 },
          both: { memoryMb: 256, memoryPercent: 18 },
          badPercent: { memoryMb: 256, memoryPercent: 200 },
          none: { deps: "x" },
        },
      },
    }));
    const total = 7826940;   // 这台平板的 MemTotal（kB）
    assert.equal(logic.reserve(file, "fixed", total), "262144");
    assert.equal(logic.reserve(file, "percent", total), String(Math.floor(total / 100) * 18));
    assert.equal(logic.reserve(file, "both", total), String(Math.floor(total / 100) * 18), "两个都有时按百分比");
    assert.equal(logic.reserve(file, "badPercent", total), "262144", "百分比不合法（>100）就退回固定值");
    assert.equal(logic.reserve(file, "none", total), "-1");
    assert.equal(logic.reserve(file, "percent", 0), "0", "读不到总内存时按 0 预留");
  });

  await test("启动器（原生）：停用标记 files/cli/.disabled/<名字> 存在就是停用；sha256 和系统的一致", () => {
    const tools = join(root, "disabled-tools");
    mkdirSync(join(tools, ".disabled"), { recursive: true });
    assert.equal(logic.disabled(tools, "libtv"), false);
    writeFileSync(join(tools, ".disabled", "libtv"), "");
    assert.equal(logic.disabled(tools, "libtv"), true);
    assert.equal(logic.disabled(tools, "python"), false);
    for (const text of ["", "abc", "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-1a2b3c4d", "x".repeat(200)]) {
      assert.equal(logic.sha(text), sha(text), `sha256("${text.slice(0, 20)}") 不对`);
    }
  });

  await test("启动器（原生）：规则文件里的 cliPolicy 按工具给出内存预估、依赖子目录和 PYTHONUSERBASE；没有就认不出", () => {
    const file = join(root, "policy.json");
    writeFileSync(file, JSON.stringify({
      cliPolicy: {
        tools: {
          libtv: { memoryMb: 128 },
          python: { deps: "py-ext", memoryMb: 256, userBase: true },
          ffmpeg: { deps: "ffmpeg-cache", memoryMb: 512 },
        },
      },
    }));
    assert.deepEqual(logic.policy(file, "python"), { policy: "1", memory: "256", deps: "py-ext", userBase: "1", builds: "0" });
    assert.deepEqual(logic.policy(file, "libtv"), { policy: "1", memory: "128", deps: "-", userBase: "0", builds: "0" });
    assert.deepEqual(logic.policy(file, "ffmpeg"), { policy: "1", memory: "512", deps: "ffmpeg-cache", userBase: "0", builds: "0" });
    assert.equal(logic.policy(file, "ghost").policy, "0");
    writeFileSync(file, JSON.stringify({ rw: ["/"] }));
    assert.equal(logic.policy(file, "python").policy, "0", "1.6.6 的旧规则（没有 cliPolicy）不该认");
  });

  await test("启动器（原生）：项目依赖目录 = ~/.zcode/projects/<sha256(工作区) 前 16 位>/，project 文件记着工作区", () => {
    const projects = join(root, "projects");
    const first = logic.cache(projects, otherWorkspace);
    const hash = sha(otherWorkspace).slice(0, 16);
    assert.equal(first.dir, join(projects, hash));
    assert.equal(first.deps, join(projects, hash, "py-ext"));
    assert.equal(first.project, otherWorkspace);
    assert.equal(readFileSync(join(first.dir, "project"), "utf8"), `${otherWorkspace}\n`);
    assert.equal(statSync(first.dir).isDirectory(), true);
    // 换一个工作区：另一个目录；原来那个的 project 文件不动。
    const second = logic.cache(projects, defaultWorkspace);
    assert.equal(second.dir, join(projects, sha(defaultWorkspace).slice(0, 16)));
    assert.equal(readFileSync(join(first.dir, "project"), "utf8"), `${otherWorkspace}\n`);
    // project 文件被改过就改回来。
    writeFileSync(join(first.dir, "project"), "stale\n");
    assert.equal(logic.cache(projects, otherWorkspace).project, otherWorkspace);
  });

  await test("窄权限方案（原生）：只给当前工作区、/dev、本项目依赖目录；只读的是自己的程序目录、glibc、证书和系统目录", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, file, baseRo } = narrowFixture();
    const wsReal = realpathSync(ws);
    const plan = logic.plan(file, "python", ws, cliRoot, cliHome, baseRo);
    assert.equal(plan.ok, "1", plan.why);
    assert.equal(plan.tool, "python");
    assert.equal(plan.workspace, wsReal);
    assert.equal(plan.deps, join(projects, sha(ws).slice(0, 16), "py-ext"));
    assert.equal(plan.tool_dir, join(cliRoot, "python"));
    assert.equal(plan.tmp, join(cliHome, "python", "tmp"));
    assert.deepEqual(plan.rw, [wsReal, "/dev", plan.deps]);
    assert.deepEqual(plan.ro, [join(cliRoot, "python"), join(engine, "glibc"), join(engine, "cli-certs"), "/system", "/vendor", "/product", "/odm", "/oem", "/apex", "/data/app", "/proc", "/dev"]);
    // 工作区本来就在 files/home 下面，所以不能拿 files/home 整棵当「不许碰」；列的是具体的几处。
    const forbidden = [
      "/storage/emulated/0/Download", join(wsRoot, "ws-2"), join(dataDir, "files/home/.zcode/cli"), join(engine, "main.mjs"),
      join(dataDir, "files/logs"), join(cliHome, "libtv"), join(cliRoot, "libtv"), join(dataDir, "shared_prefs"),
    ];
    for (const path of [...plan.rw, ...plan.ro]) {
      for (const bad of forbidden) assert.equal(path === bad || path.startsWith(`${bad}/`), false, `${path} 不该在允许范围里`);
    }
    // 「目标是个目录就放行」只对允许范围的长辈成立：工作区的各级祖先、依赖目录的上一级在；下载文件夹、别的项目不在。
    for (const ancestor of [dataDir, join(dataDir, "files"), join(dataDir, "files/home"), join(dataDir, "files/home/.zcode"), wsRoot, projects, join(projects, sha(ws).slice(0, 16))]) {
      assert.equal(plan.anc.includes(ancestor), true, `长辈目录 ${ancestor} 该放行`);
    }
    for (const bad of ["/storage/emulated/0", "/storage/emulated/0/Download", join(wsRoot, "ws-2"), join(dataDir, "files/home/.zcode/cli"), join(dataDir, "files/logs")]) {
      assert.equal(plan.anc.includes(bad), false, `${bad} 不该放行`);
    }
    assert.equal(plan.anc.includes("/"), false);

    // libtv 没有依赖子目录；ffmpeg 的是 ffmpeg-cache。
    assert.equal(logic.plan(file, "libtv", ws, cliRoot, cliHome, baseRo).deps, "");
    assert.equal(logic.plan(file, "ffmpeg", ws, cliRoot, cliHome, baseRo).deps, join(projects, sha(ws).slice(0, 16), "ffmpeg-cache"));
  });

  await test("窄权限方案（原生）：工作区不合法就退回默认工作区、且不给依赖目录；规则不全、工具不明就失败（全拒）", () => {
    const { dataDir, wsRoot, cliRoot, cliHome, ws, file, baseRo } = narrowFixture();
    const systemOnly = ["/system", "/proc"];
    for (const bad of [join(dataDir, "files/home"), wsRoot, join(ws, "sub"), "/", "", join(wsRoot, "ws-escape")]) {
      const plan = logic.plan(file, "python", bad, cliRoot, cliHome, systemOnly);
      assert.equal(plan.ok, "1", `${bad}：${plan.why}`);
      assert.equal(plan.workspace, join(wsRoot, "default"), `${bad} 该退回默认工作区`);
      assert.equal(plan.deps, "", `${bad} 不该给依赖目录`);
      assert.deepEqual(plan.rw, [join(wsRoot, "default"), "/dev"]);
    }
    assert.equal(logic.plan(file, "python", ws, "", cliHome, systemOnly).ok, "0", "没有工具目录该失败");
    assert.equal(logic.plan(file, "ghost", ws, cliRoot, cliHome, systemOnly).ok, "0", "清单里没有的工具该失败");
    assert.equal(logic.plan(file, "../x", ws, cliRoot, cliHome, systemOnly).ok, "0", "工具名带斜杠该失败");
    assert.equal(logic.plan(file, "", ws, cliRoot, cliHome, systemOnly).ok, "0", "没有工具名该失败");
    const old = join(root, "narrow-old.json");
    writeFileSync(old, JSON.stringify({ rw: ["/"], cliRoot, cliHome }));
    const plan = logic.plan(old, "python", ws, cliRoot, cliHome, systemOnly);
    assert.equal(plan.ok, "0", "1.6.6 的旧规则（没有 cliPolicy）该失败");
    assert.match(plan.why, /cliPolicy/);
    const partial = join(root, "narrow-partial.json");
    writeFileSync(partial, JSON.stringify({ cliPolicy: { workspaceRoot: wsRoot, tools: { python: { memoryMb: 256 } } } }));
    assert.equal(logic.plan(partial, "python", ws, cliRoot, cliHome, systemOnly).ok, "0", "cliPolicy 缺路径该失败");
  });

  await test("设置页：开关——关掉写停用标记和注册表、随行技能删掉并清残留；打开再同步回来；没装的报错", () => {
    resetAll();
    installFake("python");
    const skill = join(home, ".zcode", "skills", "cli-python");
    const override = `${skill}/SKILL.md`;
    writeFileSync(join(home, ".zcode", "cli", "config.json"), JSON.stringify({ skillOverrides: { [override]: { enable: false }, "/other/SKILL.md": { enable: false } } }));
    assert.equal(existsSync(disabledFile(appDir, "python")), false);

    const off = settingsSetEnabled("python", false, context());
    assert.deepEqual(off, { ok: true, name: "python", enabled: false });
    assert.equal(isDisabled(appDir, "python"), true);
    assert.equal(existsSync(disabledFile(appDir, "python")), true);
    assert.equal(readRegistry(appDir).python.enabled, false);
    assert.equal(existsSync(skill), false, "停用后随行技能该删掉");
    const overrides = JSON.parse(readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8")).skillOverrides;
    assert.equal(override in overrides, false, "skillOverrides 里该清掉这份技能的残留");
    assert.equal("/other/SKILL.md" in overrides, true, "别的技能的开关不该动");
    assert.equal(installedTools(appDir).find((tool) => tool.name === "python").enabled, false);

    const on = settingsSetEnabled("python", true, context());
    assert.deepEqual(on, { ok: true, name: "python", enabled: true });
    assert.equal(existsSync(disabledFile(appDir, "python")), false);
    assert.equal(readRegistry(appDir).python.enabled, true);
    assert.equal(readFileSync(join(skill, "SKILL.md"), "utf8"), readFileSync(join(engineDir, "cli", "skills", "cli-python", "SKILL.md"), "utf8"), "打开后随行技能该同步回来");
    assert.throws(() => settingsSetEnabled("ffmpeg", true, context()), /没有装/);
    assert.throws(() => settingsSetEnabled("../x", true, context()), /工具名不对/);
  });

  await test("设置页：开关——注册表写不进去就把停用标记改回原样，不留半截状态", () => {
    resetAll();
    installFake("python");
    mkdirSync(join(appDir, "files", "cli", ".disabled"), { recursive: true });
    chmodSync(join(appDir, "files", "cli"), 0o555);
    try {
      assert.throws(() => settingsSetEnabled("python", false, context()), /开关没有切过去/);
      assert.equal(isDisabled(appDir, "python"), false, "写注册表失败后不该留着停用标记");
    } finally {
      chmodSync(join(appDir, "files", "cli"), 0o755);
    }
    assert.equal(readRegistry(appDir).python.enabled, undefined, "注册表不该被改过");
  });

  await test("设置页：换档只对有两档的工具；非法档、没装的都报错；换完注册表里是那一档", () => {
    resetAll();
    installFake("python");
    installFake("libtv");
    assert.deepEqual(settingsSetMode("python", "heavy", context()), { ok: true, name: "python", mode: "heavy" });
    assert.equal(readRegistry(appDir).python.mode, "heavy");
    assert.equal(installedTools(appDir).find((tool) => tool.name === "python").mode, "heavy");
    assert.match(statusLine(appDir), /Python（外置）：已启用（当前档位：大活优先/);
    assert.throws(() => settingsSetMode("python", "turbo", context()), /没有「turbo」这一档/);
    assert.throws(() => settingsSetMode("libtv", "heavy", context()), /没有档位/);
    assert.throws(() => settingsSetMode("ffmpeg", "heavy", context()), /没有装/);
    assert.equal(readRegistry(appDir).python.mode, "heavy", "失败的换档不该改动注册表");
  });

  await test("设置页：清除登录只给要登录的工具；删工具连程序、家、注册表、停用标记、随行技能一起删，别的工具不动", () => {
    resetAll();
    installFake("libtv");
    installFake("python");
    writeFileSync(join(homeDir(appDir, "libtv"), "credentials.json"), "{}");
    assert.throws(() => settingsClearHome("python", context()), /没有登录凭据/);
    const cleared = settingsClearHome("libtv", context());
    assert.deepEqual(cleared, { ok: true, name: "libtv" });
    assert.equal(existsSync(homeDir(appDir, "libtv")), false);
    assert.equal(existsSync(join(toolDir(appDir, "libtv"), "bin", "libtv")), true, "清登录不该删程序");
    setDisabled(appDir, "python", true);
    const removed = settingsRemove("python", context());
    assert.equal(removed.ok, true);
    assert.equal(existsSync(toolDir(appDir, "python")), false);
    assert.equal(existsSync(homeDir(appDir, "python")), false);
    assert.equal(existsSync(disabledFile(appDir, "python")), false);
    assert.equal("python" in readRegistry(appDir), false);
    assert.equal(existsSync(join(home, ".zcode", "skills", "cli-python")), false, "卸载后随行技能该删掉");
    assert.equal("libtv" in readRegistry(appDir), true, "别的工具的注册表条目不该动");
    assert.equal(existsSync(join(toolDir(appDir, "libtv"), "bin", "libtv")), true);
    assert.throws(() => settingsClearHome("python", context()), /没有登录凭据|没有装/);
  });

  await test("设置页：列表给已装（开关、档位、登录）和能装的（体积、许可、内存提醒）；装只能装清单里的名字", () => {
    resetAll();
    installFake("libtv");
    const view = settingsView(appDir);
    assert.equal(view.ok, true);
    assert.deepEqual(view.installed.map((tool) => tool.name), ["libtv"]);
    assert.equal(view.installed[0].enabled, true);
    assert.equal(view.installed[0].hasAuth, true);
    assert.equal(view.installed[0].modes, null);
    assert.deepEqual(view.available.map((tool) => tool.name), ["python", "ffmpeg", "curl", "rust"]);
    const ffmpeg = view.available.find((tool) => tool.name === "ffmpeg");
    assert.equal(ffmpeg.license, "GPL-3.0-or-later");
    assert.equal(ffmpeg.hasAuth, false);
    assert.ok(ffmpeg.downloadBytes > 0 && ffmpeg.installedBytes > 0 && /12 GB/.test(ffmpeg.memoryNote));
    assert.equal(view.job, null);
    const unknown = settingsInstall("ghost", context());
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /清单里没有/);
  });

  await test("管理接口：没有令牌 503、令牌不对 401；/cli/* 认管理令牌；/mcp 已经没有了", async () => {
    resetAll();
    installFake("libtv");
    const list = await respond(ADMIN, { method: "GET", url: "/cli/list", authorization: `Bearer ${ADMIN}` }, context());
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.installed.map((tool) => tool.name), ["libtv"]);
    assert.equal((await respond(ADMIN, { method: "GET", url: "/cli/list", authorization: "Bearer wrong" }, context())).status, 401);
    assert.equal((await respond(ADMIN, { method: "GET", url: "/cli/list" }, context())).status, 401);
    assert.equal((await respond("", { method: "GET", url: "/cli/list", authorization: `Bearer ${ADMIN}` }, context())).status, 503);
    const status = await respond(ADMIN, { method: "GET", url: "/cli/install-status", ...adminHeaders }, context());
    assert.deepEqual(status.body, { ok: true, job: null });
    const off = await respond(ADMIN, { method: "POST", url: "/cli/set-enabled", ...adminHeaders, body: JSON.stringify({ name: "libtv", enabled: false }) }, context());
    assert.deepEqual(off.body, { ok: true, name: "libtv", enabled: false });
    assert.equal(isDisabled(appDir, "libtv"), true);
    const bad = await respond(ADMIN, { method: "POST", url: "/cli/set-mode", ...adminHeaders, body: JSON.stringify({ name: "libtv", mode: "heavy" }) }, context());
    assert.equal(bad.body.ok, false);
    assert.match(bad.body.error, /没有档位/);
    const garbage = await respond(ADMIN, { method: "POST", url: "/cli/remove", ...adminHeaders, body: "{" }, context());
    assert.equal(garbage.body.ok, false);
    assert.equal((await respond(ADMIN, { method: "GET", url: "/cli/remove", ...adminHeaders }, context())).status, 405);
    for (const url of ["/mcp", "/", "/cli/unknown"]) {
      const gone = await respond(ADMIN, { method: "POST", url, ...adminHeaders, body: "{}" }, context());
      assert.equal(gone.status, 404, `${url} 不该有`);
    }
  });

  await test("登记：模型那一侧是 stdio 的 MCP（命令 + 脚本，没有地址和令牌）；免确认只有 cli_list；配置读不懂就不动", () => {
    const configHome = join(root, "register-home");
    mkdirSync(join(configHome, ".zcode", "cli"), { recursive: true });
    const file = join(configHome, ".zcode", "cli", "config.json");
    writeFileSync(file, JSON.stringify({ mcp: { servers: { other: { type: "stdio", command: "x" } } }, permission: { allowedTools: ["mcp__zcode_cli__cli_install"] }, token: "keep-me" }));
    const registered = registerCliServer({ home: configHome, nodeBin: "/data/app/libnode.so", engineDir, log: () => {} });
    assert.equal(registered.command, "/data/app/libnode.so");
    assert.deepEqual(registered.args, [join(engineDir, "cli", "agent-server.mjs")]);
    assert.equal("url" in registered, false);
    assert.equal("headers" in registered, false);
    const config = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(config.token, "keep-me");
    assert.deepEqual(config.mcp.servers.other, { type: "stdio", command: "x" });
    assert.deepEqual(config.permission.allowedTools, ["mcp__zcode_cli__cli_list"]);
    // 没有 node 启动器：把这一条删掉（不登记一个起不来的服务）。
    registerCliServer({ home: configHome, nodeBin: "", engineDir, log: () => {} });
    assert.equal("zcode_cli" in JSON.parse(readFileSync(file, "utf8")).mcp.servers, false);
    // 读不懂的配置：一个字节都不动。
    writeFileSync(file, "{ not json");
    const before = readFileSync(file, "utf8");
    assert.equal(registerCliServer({ home: configHome, nodeBin: "/x", engineDir, log: () => {} }), undefined);
    assert.equal(readFileSync(file, "utf8"), before);
  });

  await test("shell 函数：每个工具一个同名函数；没装 127、被停用 126、清单外 127；装了就把入口和参数原样交给启动器", () => {
    resetAll();
    const shellHome = join(root, "shell-home");
    installShellFunctions(shellHome);
    const script = readFileSync(join(shellHome, ".zcode", "cli-tools.sh"), "utf8");
    for (const name of ["libtv", "python", "ffmpeg", "curl", "rust", "rustc", "cargo", "zc_cli"]) assert.match(script, new RegExp(`^${name}\\(\\)`, "m"), `少了 ${name} 函数`);
    assert.equal(script.includes("cli_install"), false, "shell 函数里还在提 cli_install");
    const run = (line) => spawnSync("/bin/sh", ["-c", `. ${JSON.stringify(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: nativeDir },
    });
    const missing = run("python --version");
    assert.equal(missing.status, 127);
    assert.match(missing.stderr, /还没有装/);
    assert.match(missing.stderr, /设置 → CLI/);
    const ghost = run("zc_cli ghost --version");
    assert.equal(ghost.status, 127);
    assert.match(ghost.stderr, /清单里没有这个工具/);

    installFake("python");
    installFake("libtv");
    fakeLauncher(['echo "rules=$ZCODE_GUARD_RULES"', 'echo "home=$ZCODE_CLI_HOME"', 'echo "program=$1"', "shift", 'echo "argc=$#"', 'for a in "$@"; do echo "arg=$a"; done']);
    const ok = run("python -m pip --version");
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(ok.stdout.split("\n").slice(0, 5), [
      `rules=${rulesFile}`,
      `home=${homeDir(appDir, "python")}`,
      `program=${join(toolDir(appDir, "python"), "bin", "python3.13")}`,
      "argc=3",
      "arg=-m",
    ]);
    assert.equal(run("zc_cli libtv status --json").stdout.split("\n")[2], `program=${join(toolDir(appDir, "libtv"), "bin", "libtv")}`);
    setDisabled(appDir, "libtv", true);
    const disabled = run("libtv --version");
    assert.equal(disabled.status, 126);
    assert.match(disabled.stderr, /被停用/);
  });

  console.log(failures.length ? `\n${failures.length} 组没过：\n${failures.map((line) => `  - ${line}`).join("\n")}` : `\nok：${passed} 组全部通过`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
