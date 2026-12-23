// CLI 环境（1.6.7）：清单、开关与档位、随行技能、跑、管理接口、启动器和窄权限的纯逻辑。电脑上能测的部分都测；
// 真机上跑 glibc 程序的部分在 `npm run` 之外（要平板，见 docs/1.6.7 的实测节）。
//
//   node tools/test-cli.mjs
//
// 安装器（下载、解包、原子切换、互斥）单独在 tools/test-cli-install.mjs。
//
// 钉住的规矩：
//   - 模型手里只有 cli_list / cli_run / cli_serve / cli_stop / cli_services；没有 cli_install，装、删、开关、换档只在「设置 → CLI」里由用户做
//   - 免确认只有 cli_list 和 cli_services；cli_run / cli_serve / cli_stop 要用户确认；常驻 serve 的纯逻辑在 tools/test-cli-serve.mjs
//   - 清单十七个工具：libtv / curl / rust / dart / r / octave / php / dotnet / ssh / latex / pandoc（只有开关）、python / ffmpeg / jdk / imagemagick / sqlline / ocr（开关 + 两档）；下载地址是「官方 + 镜像」，镜像只是换来源，校验不变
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
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installShellFunctions } from "../engine/cli-tools.mjs";
import { BUILTIN_COMMANDS, BUILTIN_ENV } from "../engine/cli/builtin-tools.mjs";
// 1.7.7：外置 Pandoc 的包清单常量（生成器产出）；下面钉 pandoc 条目时和清单逐个对。
import { PANDOC_CONTENT_SHA256, PANDOC_DOWNLOAD_BYTES, PANDOC_INSTALLED_BYTES, PANDOC_PACKAGES_SHA256, PANDOC_PICK_BYTES, PANDOC_UNPACK_PEAK_BYTES } from "../engine/cli/pandoc-packages.mjs";
import { respond } from "../engine/cli/http.mjs";
import { jdkLaunchArgs, JDK_LOCALE, JDK_TMP_SUBDIR } from "../engine/cli/jdk-launch.mjs";
import { launchJvmArgs, launchClasspath, missingDefaults, runtimeLaunchArgs } from "../engine/cli/runtime-launch.mjs";
import { runTool, toolEnvironment, EXIT_TIMEOUT } from "../engine/cli/run.mjs";
import {
  callTool,
  CLI_TOOLS,
  gitSshCommandFor,
  listView,
  modeRule,
  registerCliServer,
  settingsClearHome,
  settingsInstall,
  settingsRemove,
  settingsSetEnabled,
  settingsSetMode,
  settingsView,
  statusLine,
  syncGitSshEnvironment,
  toolDefinitions,
} from "../engine/cli/server.mjs";
import { CATALOG, catalogEntry, disabledFile, homeDir, installedTools, isDisabled, programEntry, readRegistry, setDisabled, toolDir, writeRegistry } from "../engine/cli/state.mjs";
import { resolveWorkspace, workspaceOrDefault } from "../engine/cli/workspace.mjs";

// glibc 套的编号表（和 tools/native/cli-policy.h 同一组，下面拿 C 小程序问出来的表钉着两边一样）。
const { GLIBC_SET_IDS, writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");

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
  for (const name of [...CATALOG.map((entry) => entry.name), "demo"]) uninstallFake(name);
  rmSync(join(home, ".zcode", "skills"), { recursive: true, force: true });
  mkdirSync(join(home, ".zcode", "skills"), { recursive: true });
  rmSync(join(home, ".zcode", "cli", "config.json"), { force: true });
}

/** 假的统一入口（libzctool.so）：把拿到的参数、当前目录和环境原样打出来。 */
function fakeEntry(lines) {
  writeFileSync(join(nativeDir, "libzctool.so"), ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(join(nativeDir, "libzctool.so"), 0o755);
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
    "    if (argc < 2) return 64;",
    '    if (strcmp(argv[1], "glibc-ids") == 0) {',
    "        for (int i = 0; i < ZC_CLI_GLIBC_SET_COUNT; i++) printf(\"id=%s\\n\", zc_cli_glibc_set_ids[i]);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "glibc-info") == 0) {',
    "        if (argc < 3) return 64;",
    "        char dir[32] = \"\", loader[32] = \"\";",
    "        int known = zc_cli_glibc_set_known(argv[2]);",
    "        if (known) { zc_cli_glibc_set_dir_name(argv[2], dir, sizeof dir); zc_cli_glibc_set_loader_name(argv[2], loader, sizeof loader); }",
    "        printf(\"known=%d\\ndir=%s\\nloader=%s\\n\", known, dir, loader);",
    "        return 0;",
    "    }",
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
    '    if (strcmp(argv[1], "glibc-field") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        char value[32] = \"\";",
    "        int state = zc_cli_policy_tool(json, argv[3], &open, &close) ? glibc_field(open, close, value, sizeof value) : -2;",
    "        printf(\"state=%d\\nvalue=%s\\n\", state, value);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "self-exe-field") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        int state = zc_cli_policy_tool(json, argv[3], &open, &close) ? self_exe_field(open, close) : -2;",
    "        printf(\"state=%d\\n\", state);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "passwd-field") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        int state = zc_cli_policy_tool(json, argv[3], &open, &close) ? passwd_field(open, close) : -2;",
    "        printf(\"state=%d\\n\", state);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "passwd-env") == 0) {',
    "        if (argc < 3) return 64;",
    "        char out[PATH_MAX + 64] = \"\";",
    "        int ok = build_passwd_env(argv[2], out, sizeof out);",
    "        printf(\"ok=%d\\nvalue=%s\\n\", ok, ok ? out : \"\");",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "runtime-field") == 0) {',
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        char runtime[128] = \"\";",
    "        int state = zc_cli_policy_tool(json, argv[3], &open, &close) ? runtime_field(open, close, runtime, sizeof runtime) : -2;",
    "        printf(\"state=%d\\nvalue=%s\\n\", state, runtime);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "program-owned") == 0) {',
    "        printf(\"owned=%d\\n\", program_owned(argv[2], argv[3], argv[4], strcmp(argv[5], \"-\") == 0 ? \"\" : argv[5]));",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "timezone-name") == 0) {',
    "        printf(\"ok=%d\\n\", timezone_name_ok(argv[2]));",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "timezone-env") == 0) {',
    "        char zone[64] = \"\";",
    "        const char *why = \"\";",
    "        unsetenv(\"ZC_TEST_TIMEZONE\");",
    "        if (strcmp(argv[2], \"-\") != 0) setenv(\"ZC_TEST_TIMEZONE\", argv[2], 1);",
    "        int state = build_timezone_env(argv[3], zone, sizeof zone, &why);",
    "        printf(\"state=%d\\nzone=%s\\nwhy=%s\\n\", state, zone, why);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "glibc-select") == 0) {',
    "        char id[16] = \"\", dir[PATH_MAX], loader[PATH_MAX];",
    "        const char *why = \"\";",
    "        const char *version = strcmp(argv[2], \"-\") == 0 ? NULL : argv[2];",
    "        int choice = select_glibc(version, argv[3], argv[4], id, sizeof id, dir, sizeof dir, loader, sizeof loader, &why);",
    "        printf(\"choice=%d\\nid=%s\\nwhy=%s\\ndir=%s\\nloader=%s\\n\", choice, id, why, choice >= 0 ? dir : \"\", choice >= 0 ? loader : \"\");",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "glibc-libpath") == 0) {',
    "        char path[PATH_MAX * 3];",
    "        library_path_for(argv[2], argv[3], argv[4], path, sizeof path);",
    "        printf(\"path=%s\\n\", path);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "redirect-env") == 0) {',
    "        if (argc < 6) return 64;",
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        if (!zc_cli_policy_tool(json, argv[3], &open, &close)) { printf(\"state=-2\\nwhy=no-tool\\nenv=\\nset=\\n\"); free(json); return 0; }",
    "        char env[PATH_MAX * 10];",
    "        const char *why = \"\";",
    "        int state = build_redirect_env(open, close, argv[4], argv[5], env, sizeof env, &why);",
    "        unsetenv(\"ZC_PATH_REDIRECT\");",
    "        if (state > 0) setenv(\"ZC_PATH_REDIRECT\", env, 1);",
    "        const char *got = getenv(\"ZC_PATH_REDIRECT\");",
    "        printf(\"state=%d\\nwhy=%s\\nenv=%s\\nset=%s\\n\", state, why, state > 0 ? env : \"\", got ? got : \"\");",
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
    '    if (strcmp(argv[1], "deps-env") == 0) {',
    "        if (argc < 4) return 64;",
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        const char *open = NULL, *close = NULL;",
    "        const char *value = NULL;",
    "        if (zc_cli_policy_tool(json, argv[3], &open, &close)) value = zc_json_key(open, close, \"depsEnv\");",
    "        char names[DEPS_ENV_MAX][DEPS_NAME_CAP], values[DEPS_ENV_MAX][DEPS_VALUE_CAP], why[256] = \"\";",
    "        int count = -2;",
    "        if (value) { const char *o = NULL, *c = NULL; if (zc_json_object(value, close, &o, &c)) count = parse_deps_env_object(o, c, names, values, DEPS_ENV_MAX, why, sizeof why); else snprintf(why, sizeof why, \"not-object\"); }",
    "        printf(\"count=%d\\nwhy=%s\\n\", count, why);",
    "        for (int i = 0; i < count; i++) printf(\"item=%s=%s\\n\", names[i], values[i]);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "deps-expand") == 0) {',
    "        if (argc < 5) return 64;",
    "        char out[DEPS_VALUE_CAP], why[256] = \"\";",
    "        int ok = expand_deps_env_value(argv[2], argv[3], argv[4], out, sizeof out, why, sizeof why);",
    "        printf(\"ok=%d\\nvalue=%s\\nwhy=%s\\n\", ok, ok ? out : \"\", why);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "deps-ensure") == 0) {',
    "        if (argc < 5) return 64;",
    "        char why[256] = \"\";",
    "        int ok = ensure_deps_directory(argv[2], argv[3], argv[4], why, sizeof why);",
    "        printf(\"ok=%d\\nwhy=%s\\n\", ok, why);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "deps-ensure-file") == 0) {',
    "        if (argc < 5) return 64;",
    "        char why[256] = \"\";",
    "        int ok = ensure_deps_file_path(argv[2], argv[3], argv[4], why, sizeof why);",
    "        printf(\"ok=%d\\nwhy=%s\\n\", ok, why);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "xdg-paths") == 0) {',
    "        if (argc < 3) return 64;",
    "        char config[PATH_MAX], data[PATH_MAX], cache[PATH_MAX], why[256] = \"\";",
    "        int ok = build_xdg_deps_paths(argv[2], config, sizeof config, data, sizeof data, cache, sizeof cache, why, sizeof why);",
    "        printf(\"ok=%d\\nconfig=%s\\ndata=%s\\ncache=%s\\nwhy=%s\\n\", ok, ok ? config : \"\", ok ? data : \"\", ok ? cache : \"\", why);",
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
    glibcField: (jsonFile, tool) => parse(ask("glibc-field", jsonFile, tool).stdout),
    selfExeField: (jsonFile, tool) => parse(ask("self-exe-field", jsonFile, tool).stdout).state,
    passwdField: (jsonFile, tool) => parse(ask("passwd-field", jsonFile, tool).stdout).state,
    passwdEnv: (home) => parse(ask("passwd-env", home).stdout),
    runtimeField: (jsonFile, tool) => parse(ask("runtime-field", jsonFile, tool).stdout),
    owned: (program, tools, name, runtime) => Number(parse(ask("program-owned", program, tools, name, runtime ?? "-").stdout).owned),
    timezoneName: (name) => parse(ask("timezone-name", name).stdout).ok,
    timezoneEnv: (deviceZone, zoneinfoDir) => parse(ask("timezone-env", deviceZone, zoneinfoDir).stdout),
    glibcIds: () => ask("glibc-ids").stdout.split("\n").filter((line) => line.startsWith("id=")).map((line) => line.slice(3)),
    glibcInfo: (id) => parse(ask("glibc-info", id).stdout),
    selectGlibc: (version, base, loaderDir) => parse(ask("glibc-select", version === null || version === undefined ? "-" : version, base, loaderDir).stdout),
    libraryPath: (dir, lib, parent) => parse(ask("glibc-libpath", dir, lib, parent).stdout).path,
    redirectEnv: (jsonFile, tool, toolRoot, homeRoot) => parse(ask("redirect-env", jsonFile, tool, toolRoot, homeRoot).stdout),
    cache: (projectsRoot, raw) => parse(ask("cache", projectsRoot, raw).stdout),
    depsEnv: (jsonFile, tool) => parse(ask("deps-env", jsonFile, tool).stdout),
    depsExpand: (name, template, deps) => parse(ask("deps-expand", name, template, deps).stdout),
    depsEnsure: (deps, cache, suffix) => parse(ask("deps-ensure", deps, cache, suffix).stdout),
    depsEnsureFile: (deps, cache, suffix) => parse(ask("deps-ensure-file", deps, cache, suffix).stdout),
    xdgPaths: (deps) => parse(ask("xdg-paths", deps).stdout),
    plan: (jsonFile, tool, project, cliRoot, cliHome, baseRo) => parse(ask("plan", jsonFile, tool, project ?? "", cliRoot, cliHome, ...baseRo).stdout),
  };
}

/**
 * 统一入口（tools/native/zctool.c）的纯逻辑——电脑上编成小程序，一条一条地问：
 * 工具名 / --program 路径的规矩、白名单继承、环境拼装、规则文件里 cliPolicy 的取法、注册表记录的取法。
 * 它的 main 跑不了（要 /proc/self/exe 在 /data/app 下面），所以把 main 换个名字带着、不调。
 */
function zctoolLogic() {
  const native = fileURLToPath(new URL("../tools/native/", import.meta.url));
  const source = join(root, "zctool-logic.c");
  const program = join(root, "zctool-logic");
  writeFileSync(source, [
    "/* 由 tools/test-cli.mjs 生成。电脑上验统一入口（zctool.c）的参数校验、环境白名单和规则 / 注册表解析。 */",
    "#define main zctool_main",
    '#include "zctool.c"',
    "#undef main",
    "#include <stdio.h>",
    "#include <stdlib.h>",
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
    "    if (argc < 2) return 64;",
    '    if (strcmp(argv[1], "name") == 0) return plain_tool_name(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "relprog") == 0) return relative_program_ok(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "keep") == 0) return inherit_env(argv[2]) ? 0 : 1;',
    '    if (strcmp(argv[1], "pkg") == 0) {',
    "        if (argc < 3) return 64;",
    "        char pkg[256] = \"\";",
    "        int ok = app_package_from_self(argv[2], pkg, sizeof pkg);",
    "        printf(\"ok=%d\\npkg=%s\\n\", ok, pkg);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "env") == 0) {',
    "        if (argc < 6) return 64;",
    "        env_list list;",
    "        int ok = tool_environment(argv[2], argv[3], argv[4], argv[5], argv + 6, &list);",
    "        printf(\"ok=%d\\n\", ok);",
    "        if (ok) for (size_t i = 0; i < list.count; i++) printf(\"entry=%s\\n\", list.items[i]);",
    "        env_list_free(&list);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "rules") == 0) {',
    "        if (argc < 4) return 64;",
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        char glibc[PATH_MAX] = \"\", engine[PATH_MAX] = \"\";",
    "        const char *why = \"\";",
    "        int ok = resolve_cli_policy(json, argv[3], glibc, sizeof glibc, engine, sizeof engine, &why);",
    "        printf(\"ok=%d\\nwhy=%s\\nglibc=%s\\nengine=%s\\n\", ok, why, ok ? glibc : \"\", ok ? engine : \"\");",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "registry") == 0) {',
    "        if (argc < 4) return 64;",
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        char exe[PATH_MAX] = \"\";",
    "        int state = registry_record(json, argv[3], exe, sizeof exe);",
    "        printf(\"state=%d\\nexe=%s\\n\", state, exe);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "cc-args") == 0) {',
    "        if (argc < 4) return 64;",
    "        char **tokens = NULL;",
    "        int token_count = 0;",
    "        char output[PATH_MAX] = \"\";",
    "        char message[8192] = \"\";",
    "        int code = cc_parse_args(argc - 4, argv + 4, argv[2], argv[3], &tokens, &token_count, output, sizeof output, message, sizeof message);",
    "        printf(\"code=%d\\noutput=%s\\nmessage=%s\\n\", code, code == 0 ? output : \"\", message);",
    "        for (int i = 0; i < token_count; i++) printf(\"token=%s\\n\", tokens[i]);",
    "        free(tokens);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "cc-output") == 0) {',
    "        if (argc < 5) return 64;",
    "        char absolute[PATH_MAX] = \"\";",
    "        char message[8192] = \"\";",
    "        int code = cc_output_path(argv[2], argv[3], argv[4], absolute, sizeof absolute, message, sizeof message);",
    "        printf(\"code=%d\\nabsolute=%s\\nmessage=%s\\n\", code, code == 0 ? absolute : \"\", message);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "cc-plan") == 0) {',
    "        if (argc < 4) return 64;",
    "        cc_result result;",
    "        int code = cc_plan(argv[2], argv[3], argc - 4, argv + 4, &result);",
    "        printf(\"code=%d\\nmessage=%s\\n\", code, result.message);",
    "        if (code == 0) {",
    "            printf(\"exec=%s\\n\", result.executable);",
    "            for (int i = 0; i < result.argument_count; i++) printf(\"arg=%s\\n\", result.arguments[i]);",
    "        }",
    "        cc_result_free(&result);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "builtin-cmd") == 0) {',
    "        const char *name = argc > 2 ? argv[2] : \"\";",
    "        printf(\"regex=%d\\nallowed=%d\\nok=%d\\n\", builtin_command_name_ok(name), builtin_command_allowed(name), builtin_command_name_ok(name) && builtin_command_allowed(name));",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "builtin-danger") == 0) {',
    "        const char *name = argc > 2 ? argv[2] : \"\";",
    "        printf(\"danger=%d\\n\", builtin_env_name_forbidden(name));",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "builtin-dir") == 0) {',
    "        if (argc < 5) return 64;",
    "        char message[8192] = \"\";",
    "        int ok = builtin_ensure_directory(argv[2], argv[3], argv[4], message, sizeof message);",
    "        printf(\"ok=%d\\nmessage=%s\\n\", ok, message);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "builtin-plan") == 0) {',
    "        if (argc < 4) return 64;",
    "        builtin_result result;",
    "        int code = builtin_plan(argv[2], argv[3], argc - 4, argv + 4, &result);",
    "        printf(\"code=%d\\nmessage=%s\\n\", code, result.message);",
    "        if (code == 0) {",
    "            printf(\"exec=%s\\n\", result.executable);",
    "            for (int i = 0; i < result.argument_count; i++) printf(\"arg=%s\\n\", result.arguments[i]);",
    "            for (size_t i = 0; i < result.environment.count; i++) printf(\"entry=%s\\n\", result.environment.items[i]);",
    "        }",
    "        builtin_result_free(&result);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "run-plan") == 0) {',
    "        if (argc < 5) return 64;",
    "        char *json = slurp(argv[4]);",
    "        if (!json) return 66;",
    "        char program[PATH_MAX] = \"\";",
    "        char message[8192] = \"\";",
    "        int code = run_plan(argv[2], argv[3], argc >= 6 ? argv[5] : NULL, json, program, sizeof program, message, sizeof message);",
    "        printf(\"code=%d\\nprogram=%s\\nmessage=%s\\n\", code, code == 0 ? program : \"\", message);",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "runtime-args") == 0) {',
    "        if (argc < 4) return 64;",
    "        char *json = slurp(argv[2]);",
    "        if (!json) return 66;",
    "        runtime_launch_info plan;",
    "        char message[8192] = \"\";",
    "        int code = runtime_launch_plan(json, argv[3], argv + 4, argc - 4, &plan, message, sizeof message);",
    "        printf(\"code=%d\\npresent=%d\\napply=%d\\nmessage=%s\\nlocale=%s\\n\", code, plan.present, plan.apply, message, code == 0 ? plan.locale : \"\");",
    "        if (code == 0) {",
    "            for (int i = 0; i < plan.prefix_count; i++) {",
    "                printf(\"prefix=%s\\n\", plan.prefix[i]);",
    "                printf(\"final=%s\\n\", plan.prefix[i]);",
    "            }",
    "            for (int i = 4; i < argc; i++) printf(\"final=%s\\n\", argv[i]);",
    "        }",
    "        free(json);",
    "        return 0;",
    "    }",
    '    if (strcmp(argv[1], "runtime-env") == 0) {',
    "        if (argc < 7) return 64;",
    "        char *json = slurp(argv[5]);",
    "        if (!json) return 66;",
    "        runtime_launch_info plan;",
    "        char message[8192] = \"\";",
    "        int code = runtime_launch_plan(json, argv[6], argv + 7, argc - 7, &plan, message, sizeof message);",
    "        env_list list;",
    "        int ok = tool_environment(argv[2], argv[3], argv[4], argv[6], environ, &list);",
    "        if (ok && code == 0) ok = apply_runtime_launch_env(&list, &plan);",
    "        printf(\"code=%d\\nok=%d\\napply=%d\\nmessage=%s\\n\", code, ok, plan.apply, message);",
    "        if (ok) for (size_t i = 0; i < list.count; i++) printf(\"entry=%s\\n\", list.items[i]);",
    "        env_list_free(&list);",
    "        free(json);",
    "        return 0;",
    "    }",
    "    return 65;",
    "}",
    "",
  ].join("\n"));
  const built = spawnSync("cc", ["-std=gnu11", "-O2", "-Wall", "-Wextra", `-I${native}`, source, "-o", program], { encoding: "utf8" });
  if (built.error) throw new Error(`找不到 C 编译器 cc，编不出统一入口的逻辑测试：${built.error.message}`);
  assert.equal(built.status, 0, `编不出统一入口的逻辑测试：\n${built.stderr}`);
  assert.equal(built.stderr, "", `编统一入口有警告：\n${built.stderr}`);
  const ask = (...args) => {
    const result = spawnSync(program, args.map(String), { encoding: "utf8" });
    assert.ok(result.status === 0 || result.status === 1, `问统一入口逻辑 ${args.join(" ")} 没答上来：${result.stderr}`);
    return result;
  };
  const askWithEnv = (env, ...args) => {
    const result = spawnSync(program, args.map(String), { encoding: "utf8", env });
    assert.ok(result.status === 0 || result.status === 1, `问统一入口逻辑 ${args.join(" ")} 没答上来：${result.stderr}`);
    return result;
  };
  const parse = (stdout) => {
    const out = {};
    for (const line of stdout.split("\n")) {
      const at = line.indexOf("=");
      if (at < 0) continue;
      const key = line.slice(0, at), value = line.slice(at + 1);
      if (key === "entry" || key === "arg" || key === "token" || key === "prefix" || key === "final") (out[key] ||= []).push(value);
      else out[key] = value;
    }
    return out;
  };
  return {
    nameOk: (name) => ask("name", name).status === 0,
    relprogOk: (path) => ask("relprog", path).status === 0,
    keeps: (entry) => ask("keep", entry).status === 0,
    package: (self) => parse(ask("pkg", self).stdout),
    env: (appDir, engineDir, nativeDir, name, caller) => parse(ask("env", appDir, engineDir, nativeDir, name, ...caller).stdout),
    rules: (jsonFile, appDir) => parse(ask("rules", jsonFile, appDir).stdout),
    registry: (jsonFile, name) => parse(ask("registry", jsonFile, name).stdout),
    ccArgs: (cwd, workspace, ...args) => parse(ask("cc-args", cwd, workspace, ...args).stdout),
    ccOutput: (cwd, workspace, given) => parse(ask("cc-output", cwd, workspace, given).stdout),
    ccPlan: (appDir, cwd, ...args) => parse(ask("cc-plan", appDir, cwd, ...args).stdout),
    builtinCmd: (name) => parse(ask("builtin-cmd", name).stdout),
    builtinDanger: (name) => parse(ask("builtin-danger", name).stdout).danger === "1",
    builtinDir: (appDir, command, path) => parse(ask("builtin-dir", appDir, command, path).stdout),
    builtinPlan: (appDir, nativeDir, args, env = process.env) => parse(askWithEnv(env, "builtin-plan", appDir, nativeDir, ...args).stdout),
    runPlan: (appDir, name, program, rulesFile) =>
      parse(ask("run-plan", appDir, name, rulesFile, ...(program === null || program === undefined ? [] : [program])).stdout),
    runtimeArgs: (rulesFile, tool, ...args) => parse(ask("runtime-args", rulesFile, tool, ...args).stdout),
    runtimeEnv: (env, appDir, engineDir, nativeDir, rulesFile, tool, ...args) =>
      parse(askWithEnv(env, "runtime-env", appDir, engineDir, nativeDir, rulesFile, tool, ...args).stdout),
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
  let ztlogic;

  await test("清单：十七个工具，字段齐全；python / ffmpeg / jdk / imagemagick / sqlline / ocr 有两档和内存上限，其它工具只有开关；Godot 本版撤下", () => {
    assert.deepEqual(CATALOG.map((entry) => entry.name), ["libtv", "python", "ffmpeg", "curl", "rust", "jdk", "dart", "r", "octave", "php", "imagemagick", "dotnet", "sqlline", "ssh", "ocr", "latex", "pandoc"]);
    for (const entry of CATALOG) {
      assert.ok(entry.displayName && entry.description && entry.skill && entry.executable, `${entry.name} 缺字段`);
      if (entry.archive !== "files") assert.ok(/^[0-9a-f]{64}$/.test(entry.sha256), `${entry.name} 的 sha256 不对`);
      assert.ok(
        (entry.archive === "files" || entry.bytes > 0) && entry.installedBytes > 0 && (entry.memoryMb > 0 || entry.memoryPercent > 0),
        `${entry.name} 的体积或内存预留不对`,
      );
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
    assert.equal(catalogEntry("ffmpeg").displayName, "ffmpeg（外置）");
    assert.equal(catalogEntry("libtv").rssLimitKb, null);
    assert.equal(catalogEntry("libtv").displayName, "libtv");
    assert.equal(catalogEntry("python").userBase, true);
    assert.equal(catalogEntry("python").depsSubdir, "py-ext");
    assert.equal(catalogEntry("ffmpeg").depsSubdir, "ffmpeg-cache");
    // curl（1.6.8）：设备上直接从 Debian 官方归档 + 国内镜像站下 28 个 .deb（27 个二进制包 + base-files 取许可全文），
    // 不自己托管；每个包 3 个来源（官方归档、阿里云、华为云）、自己的字节数、sha256 和「取哪几个文件」。
    // 只有开关、没有看门狗、没有项目依赖目录；没装或停用时命令行回落系统 curl。
    const curl = catalogEntry("curl");
    assert.equal(curl.displayName, "curl（外置）");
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
    // jdk（1.6.8 外置 JDK）：完整版 Temurin 21，官方 + 清华三个镜像；tar-gz-tree 解整棵树；会编译、透传 8 个前缀。
    const jdk = catalogEntry("jdk");
    assert.deepEqual(jdk.modes, ["necessary", "heavy"]);
    assert.equal(jdk.defaultMode, "necessary");
    assert.equal(jdk.memoryMb, 1024);
    assert.equal(jdk.rssLimitKb, 3_145_728);
    assert.equal(jdk.depsSubdir, "jdk-cache");
    assert.deepEqual(jdk.depsEnv, {
      GRADLE_USER_HOME: "{deps}/gradle-home",
      MAVEN_OPTS: "-Dmaven.repo.local={deps}/maven-repository",
      ANDROID_USER_HOME: "{deps}/android-home",
    });
    assert.equal(jdk.builds, true);
    assert.equal(jdk.support, "jdk-support");
    assert.equal(jdk.executable, "bin/java");
    assert.equal(jdk.archive, "tar-gz-tree");
    assert.equal(jdk.stripPrefix, "jdk-21.0.13.1+2/");
    assert.equal(jdk.version, "21.0.13.1");
    assert.equal(jdk.bytes, 206031041);
    assert.equal(jdk.downloadBytes, 206031041);
    assert.equal(jdk.installedBytes, 362366641);
    assert.equal(jdk.license, "GPL-2.0-with-classpath-exception");
    assert.equal(jdk.upstream, "https://adoptium.net/");
    assert.equal(jdk.memoryNote, "建议 12 GB 内存及以上的手机使用。");
    assert.equal(jdk.hasAuth, false);
    assert.equal(jdk.skill, "cli-jdk");
    assert.equal(jdk.jvm, true);
    assert.equal(jdk.passthrough.length, 8);
    for (const prefix of ["JAVA", "JDK", "GRADLE", "KOTLIN", "ANDROID", "MAVEN", "ZCODE_JAVA", "CLASSPATH"]) {
      assert.ok(jdk.passthrough.includes(prefix), `passthrough 少了 ${prefix}`);
    }
    // 入口：主入口 jdk 就是 executable（bin/java），其余 8 个工具都是对象写法（bin/java + -m 模块映射的前置参数）。
    assert.deepEqual(Object.keys(jdk.programs), ["jdk-javac", "jdk-jar", "jdk-javap", "jdk-javadoc", "jdk-jmod", "jdk-jlink", "jdk-keytool", "jdk-jshell"]);
    // dart（1.6.9 外置 Dart SDK）：官方包是一个 zip、里面是整棵 dart-sdk/ 目录树（zip-tree）；只有开关；会编译；pub 源由启动器按清单设死。
    const dart = catalogEntry("dart");
    assert.equal(dart.displayName, "Dart（外置）");
    assert.equal(dart.version, "3.13.7");
    assert.equal(dart.displayVersion, "3.13.7");
    assert.equal(dart.sha256, "887cbb763bc4a1d6f3d7c34a6ea08f0f05211807abf98c06d6e4263907ccac1a");
    assert.equal(dart.bytes, 236443245);
    assert.equal(dart.downloadBytes, 236443245);
    assert.equal(dart.installedBytes, 675146306);
    assert.equal(dart.archive, "zip-tree");
    assert.equal(dart.stripPrefix, "dart-sdk/");
    assert.equal(dart.executable, "bin/dart");
    assert.equal(dart.memoryMb, 512);
    assert.equal(dart.rssLimitKb, 1_572_864);
    assert.deepEqual(dart.modes, null);
    assert.equal(dart.defaultMode, null);
    assert.equal(dart.builds, true);
    assert.equal(dart.pubHosted, "https://pub.flutter-io.cn");
    assert.equal(dart.hasAuth, false);
    assert.equal(dart.skill, "cli-dart");
    assert.equal(dart.license, "BSD-3-Clause");
    assert.equal(dart.upstream, "https://dart.dev/");
    assert.equal(dart.memoryNote, "建议 12 GB 内存及以上的手机使用。");
    // 真机验证时借用的是 jdk 的规则、没有 DART / PUB 透传也全过：环境面越小越好，不给它 passthrough；也不是 JVM 工具、
    // 没有项目依赖目录（pub 缓存默认在工具的家）、没有 userBase、没有第二个入口；整棵树装，不裁剪（没有 exclude）。
    assert.equal("passthrough" in dart, false, "dart 不该有 passthrough");
    assert.equal("jvm" in dart, false);
    assert.equal("programs" in dart, false, "dart 只有一个入口");
    assert.equal("exclude" in dart, false, "dart 整棵树装、不裁剪");
    assert.equal(dart.depsSubdir, "pub-cache");
    assert.deepEqual(dart.depsEnv, { PUB_CACHE: "{deps}" });
    assert.equal(dart.userBase, undefined);
    assert.equal(dart.support, undefined);
    // r（1.7.0 外置 R 4.5.1，界面名「R工程」）：91 个官方 .deb 走 deb-pick（CRAN 的 16 个 R 包 + Debian 11 的 71 个运行库 + gcc-10-base
    // + 3 个字体包；整棵子树 + 排除在解包时裁剪）；入口直接是包里的 usr/lib/R/bin/exec/R；附件 r-support；只有开关、不编译、
    // 没有 passthrough；六条环境变量由启动器按清单设死（engine/guard-rules.cjs 写进规则文件，{tool} / {home} 在那边展开）。
    const r = catalogEntry("r");
    assert.equal(r.displayName, "R工程（外置）");
    assert.equal(r.version, "4.5.1");
    assert.equal(r.displayVersion, "4.5.1");
    assert.equal(r.archive, "deb-pick");
    assert.equal(r.packages.length, 91);
    assert.equal(r.bytes, r.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 91 个包的下载字节之和");
    assert.equal(r.downloadBytes, r.bytes);
    assert.equal(r.installedBytes, 152279441);
    // octave（1.7.0 科学计算：外置 GNU Octave 6.2.0）：89 个 Debian 11 的官方 .deb 走 deb-pick，包清单由生成器出（engine/cli/octave-packages.mjs）；
    // 入口是包里的 usr/bin/octave-cli 落到 bin/octave-cli；只有开关、不编译、没有 passthrough、没有附件；三条环境变量由启动器按清单设死。
    const octave = catalogEntry("octave");
    assert.equal(octave.displayName, "科学计算（外置）");
    assert.match(octave.description, /不是 MATLAB/);
    assert.equal(octave.version, "6.2.0");
    assert.equal(octave.archive, "deb-pick");
    assert.equal(octave.packages.length, 89);
    assert.equal(octave.bytes, octave.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 89 个包的下载字节之和");
    assert.equal(octave.bytes, 41898946);
    assert.equal(octave.downloadBytes, 41898946);
    assert.equal(octave.installedBytes, 116549412);
    assert.match(octave.sha256, /^[0-9a-f]{64}$/);
    for (const pkg of octave.packages) {
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
      // 四个公开来源、按这个顺序：三个国内镜像 + 归档站兜底；都是 https，没有私有桶。
      assert.deepEqual(pkg.urls.map((url) => new URL(url).host), ["mirrors.huaweicloud.com", "mirrors.tuna.tsinghua.edu.cn", "mirror.nju.edu.cn", "archive.debian.org"], pkg.file);
      assert.ok(pkg.urls.every((url) => url.startsWith("https://")), pkg.file);
    }
    assert.equal(octave.executable, "bin/octave-cli");
    assert.equal(octave.programs, undefined);
    assert.equal(octave.modes, null);
    assert.equal(octave.defaultMode, null);
    assert.equal(octave.memoryMb, 256);
    assert.equal(octave.rssLimitKb, 1_572_864);
    assert.equal(octave.builds, false);
    assert.equal(octave.passthrough, undefined);
    assert.equal(octave.support, "octave-support");
    assert.deepEqual(octave.env, { OCTAVE_HOME: "{tool}", OCTAVE_EXEC_HOME: "{tool}", LC_ALL: "C.UTF-8" });
    assert.equal(octave.skill, "cli-octave");
    assert.equal(octave.memoryNote, "建议 8 GB 内存及以上的手机使用。");
    for (const pkg of r.packages) assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
    assert.equal(r.executable, "usr/lib/R/bin/exec/R");
    assert.deepEqual(r.programs, { "r-script": { program: "usr/lib/R/bin/exec/R", prepend: ["--slave", "--no-echo", "-f"], label: "Rscript" } });
    assert.equal(r.support, "r-support");
    assert.deepEqual(r.modes, null);
    assert.equal(r.defaultMode, null);
    assert.equal(r.memoryMb, 512);
    assert.equal(r.rssLimitKb, 1_572_864);
    assert.equal(r.builds, false);
    assert.equal("passthrough" in r, false, "r 不该有 passthrough");
    assert.equal(r.hasAuth, false);
    assert.equal(r.skill, "cli-r");
    assert.equal(r.license, "GPL-2.0-or-later / GPL-3.0");
    assert.equal(r.upstream, "https://www.r-project.org/");
    assert.equal(r.memoryNote, "建议 8 GB 内存及以上的手机使用。");
    // 五条静态环境变量：R_LIBS_USER 已移到 depsEnv（启动器在静态 env 之后设，避免旧值盖新值）。
    assert.deepEqual(Object.keys(r.env), ["R_HOME", "R_SHARE_DIR", "R_LIBS_SITE", "FONTCONFIG_PATH", "LC_ALL"]);
    assert.deepEqual(r.env, {
      R_HOME: "{tool}/usr/lib/R",
      R_SHARE_DIR: "{tool}/usr/share/R/share",
      R_LIBS_SITE: "{tool}/usr/lib/R/library",
      FONTCONFIG_PATH: "{tool}/etc/fonts",
      LC_ALL: "C.UTF-8",
    });
    assert.equal(r.depsSubdir, "r-lib");
    assert.deepEqual(r.depsEnv, { R_LIBS_USER: "{deps}" });
  });

  await test("清单：php（外置）——83 个 .deb 走 deb-pick、入口和附件、两条 env、glibc 2.41、时区库重定向；内存数字已和用户对齐（256 MB / 1 GB / 8 GB）", () => {
    const php = catalogEntry("php");
    assert.ok(php, "清单里没有 php");
    assert.equal(php.displayName, "PHP（外置）");
    assert.equal(php.version, "8.4.29");
    assert.match(php.description, /PHP 8\.4/);
    assert.match(php.description, /装好约 111 MB/);
    assert.equal(php.archive, "deb-pick");
    assert.equal(php.packages.length, 83);
    for (const pkg of php.packages) {
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
      assert.ok(Array.isArray(pkg.urls) && pkg.urls.length >= 5 && pkg.urls.every((url) => url.startsWith("https://")), `${pkg.file} 的来源不对`);
      // 最后一个是 Debian 官方的历史归档兜底（1.7.2）：被安全更新顶掉的旧版本在常规镜像上会 404，靠它还下得到。
      assert.match(pkg.urls[pkg.urls.length - 1], /^https:\/\/snapshot\.debian\.org\/file\/[0-9a-f]{40}\/[^/]+\.deb$/, `${pkg.file} 的最后一个来源该是 snapshot 兜底`);
      assert.ok(!pkg.urls.some((url) => /myqcloud\.com/i.test(url)), `${pkg.file} 的来源里有私有桶`);
      assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 的字节数或 sha256 不对`);
    }
    assert.equal(php.bytes, php.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 83 个包的下载字节之和");
    assert.equal(php.bytes, 35862236);
    assert.equal(php.downloadBytes, 35862236);
    assert.equal(php.installedBytes, 115845805);
    assert.match(php.sha256, /^[0-9a-f]{64}$/);
    assert.equal(php.executable, "bin/php");
    assert.equal(php.programs, undefined);
    assert.equal(php.support, "php-support");
    assert.equal(php.skill, "cli-php");
    assert.equal(php.modes, null);
    assert.equal(php.defaultMode, null);
    assert.equal(php.builds, false);
    assert.equal(php.passthrough, undefined);
    assert.equal(php.depsSubdir, "composer-cache");
    assert.deepEqual(php.depsEnv, { COMPOSER_CACHE_DIR: "{deps}" });
    assert.equal(php.glibc, "241");
    assert.equal(php.memoryMb, 256);
    assert.equal(php.rssLimitKb, 1_048_576);
    assert.deepEqual(php.env, { PHP_INI_SCAN_DIR: "{tool}/etc/php/conf.d", LC_ALL: "C.UTF-8" });
    // Debian 编的 PHP 把时区库路径写死成 /usr/share/zoneinfo：工具自己带一份，启动器按这个重定向。
    assert.deepEqual(php.redirect, { "/usr/share/zoneinfo": "{tool}/usr/share/zoneinfo" });
    assert.equal(php.memoryNote, "建议 8 GB 内存及以上的手机使用。");
  });

  await test("清单：imagemagick（外置）——111 个 .deb 走 deb-pick、对外主入口 imagemagick（cli_run 不传 program）+ 8 个 program 映射入口（程序文件 bin/magick）、7 条 env、两档只管路由、glibc 2.41；内存预留 512 MB / 看门狗 1.5 GB", () => {
    const magick = catalogEntry("imagemagick");
    assert.ok(magick, "清单里没有 imagemagick");
    assert.equal(magick.displayName, "ImageMagick（外置）");
    assert.equal(magick.version, "7.1.1");
    assert.match(magick.description, /Ghostscript/);
    assert.match(magick.description, /PS \/ EPS/);
    assert.match(magick.description, /复杂后处理/);
    assert.match(magick.description, /pdftoppm/);
    assert.ok(!magick.description.includes("SVG / PDF"), "imagemagick 简介不应把 SVG / PDF 并列当普通 PDF 卖点");
    assert.ok(!/(?<!image)magick/i.test(magick.description), "imagemagick 简介里不该出现裸 magick 命令名");
    assert.equal(magick.archive, "deb-pick");
    assert.equal(magick.packages.length, 111);
    for (const pkg of magick.packages) {
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
      assert.ok(Array.isArray(pkg.urls) && pkg.urls.length >= 6 && pkg.urls.every((url) => url.startsWith("https://")), `${pkg.file} 的来源不对`);
      assert.match(pkg.urls[pkg.urls.length - 1], /^https:\/\/snapshot\.debian\.org\/file\/[0-9a-f]{40}\/[^/]+\.deb$/, `${pkg.file} 的最后一个来源该是 snapshot 兜底`);
      assert.ok(!pkg.urls.some((url) => /myqcloud\.com/i.test(url)), `${pkg.file} 的来源里有私有桶`);
    }
    assert.equal(magick.bytes, magick.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 111 个包的下载字节之和");
    assert.equal(magick.bytes, 53730088);
    assert.equal(magick.downloadBytes, 53730088);
    assert.equal(magick.installedBytes, 153526362);
    assert.equal(magick.executable, "bin/magick");
    assert.deepEqual(Object.keys(magick.programs).sort(), ["compare", "composite", "conjure", "convert", "identify", "mogrify", "montage", "stream"]);
    for (const [name, entry] of Object.entries(magick.programs)) {
      assert.equal(entry.program, "bin/magick", `${name} 的程序该是 bin/magick`);
      assert.deepEqual(entry.prepend, [name], `${name} 的前置参数该是同名子命令`);
      assert.ok(!/(?<!image)magick\b/i.test(entry.label), `${name} 的 label 不能教裸 magick 命令：${entry.label}`);
    }
    assert.equal(magick.programs.convert.label, "convert（= imagemagick convert：改图、转格式）");
    assert.equal(magick.support, "imagemagick-support");
    assert.equal(magick.skill, "cli-imagemagick");
    assert.deepEqual(magick.modes, ["necessary", "heavy"]);
    assert.equal(magick.defaultMode, "necessary");
    assert.equal(magick.builds, false);
    assert.equal(magick.passthrough, undefined);
    assert.equal(magick.depsSubdir, undefined);
    assert.equal(magick.glibc, "241");
    assert.equal(magick.memoryMb, 512);
    assert.equal(magick.rssLimitKb, 1_572_864);
    assert.deepEqual(Object.keys(magick.env).sort(), [
      "FONTCONFIG_PATH", "GS_LIB", "LC_ALL", "LIBHEIF_PLUGIN_PATH", "MAGICK_CODER_FILTER_PATH", "MAGICK_CODER_MODULE_PATH", "MAGICK_CONFIGURE_PATH",
    ]);
    for (const value of Object.values(magick.env)) assert.ok(value.length > 0 && !/[\u0000-\u001f]/.test(value), `imagemagick 的 env 值不对：${value}`);
    assert.equal(magick.env.LC_ALL, "C.UTF-8");
    assert.equal(magick.memoryNote, "建议 8 GB 内存及以上的手机使用。");
    // 两档对模型说的规则（server.mjs 的 MODE_RULES）要有。
    const { modeRule } = createRequire(import.meta.url)("../engine/cli/server.mjs");
    for (const mode of magick.modes) assert.ok(modeRule("imagemagick", mode).length > 0, `imagemagick 的 ${mode} 档缺规则`);
    assert.equal(modeRule("dotnet", "necessary"), "", "dotnet 没有两档，不该有规则");
  });

  await test("清单：dotnet（C#）——微软官方 SDK 整树、只有微软的来源、两个附加 .deb、安装器的四个新字段、8 条 env、glibc 2.41、selfExe 和 systemTimezone", () => {
    const dotnet = catalogEntry("dotnet");
    assert.ok(dotnet, "清单里没有 dotnet");
    assert.equal(dotnet.displayName, "C#（外置）");
    assert.equal(dotnet.version, "10.0.405");
    assert.match(dotnet.description, /只有微软官方服务器/);
    assert.equal(dotnet.archive, "tar-gz-tree");
    assert.equal(dotnet.stripPrefix, undefined, "包里直接就是 dotnet、host/、sdk/…，没有最外层目录");
    assert.equal(dotnet.sha256, "3b0d8c79e3d1344218bc998a5e6bef2024a6d033826d246911a23d810097af69");
    assert.equal(dotnet.bytes, 235455556);
    assert.equal(dotnet.url, "https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-linux-arm64.tar.gz");
    // 用户定了：只留微软自己的服务器（主地址 + 微软在 Azure 上的存储），没有别的源。
    assert.deepEqual(dotnet.urls, [
      dotnet.url,
      "https://dotnetcli.blob.core.windows.net/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-linux-arm64.tar.gz",
    ]);
    // 附加包：OpenSSL（硬依赖）+ ICU（语言包，用户定了必须带），每个四个公开源 + snapshot 兜底。
    assert.equal(dotnet.extraPackages.length, 2);
    for (const pkg of dotnet.extraPackages) {
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0);
      assert.equal(pkg.urls.length, 5, `${pkg.file} 该是四个源 + 兜底`);
      assert.match(pkg.urls[4], /^https:\/\/snapshot\.debian\.org\/file\/[0-9a-f]{40}\/[^/]+\.deb$/);
      assert.ok(pkg.urls.every((url) => url.startsWith("https://") && !/myqcloud\.com/i.test(url)));
    }
    assert.deepEqual(dotnet.extraPackages[0].pick.map((rule) => rule.dest), ["lib/libssl.so.3", "lib/libcrypto.so.3", "LICENSES/libssl3t64_copyright"]);
    assert.deepEqual(dotnet.extraPackages[1].pick.map((rule) => rule.dest), ["lib/libicudata.so.76", "lib/libicui18n.so.76", "lib/libicuuc.so.76", "LICENSES/libicu76_copyright"]);
    assert.equal(dotnet.downloadBytes, dotnet.bytes + dotnet.extraPackages.reduce((sum, pkg) => sum + pkg.bytes, 0));
    assert.equal(dotnet.downloadBytes, 247754596);
    assert.equal(dotnet.installedBytes, 722463382);
    // 附件改了没跟着改常量，这里就会红。
    const sumRegularFiles = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((sum, item) => {
      const full = join(dir, item.name);
      if (item.isDirectory()) return sum + sumRegularFiles(full);
      return sum + (item.isFile() ? lstatSync(full).size : 0);
    }, 0);
    assert.equal(dotnet.installedBytes, 722459792 + sumRegularFiles(join(engineDir, "cli", "dotnet-support")));
    assert.equal(dotnet.executable, "dotnet");
    assert.equal(dotnet.programs, undefined);
    assert.equal(dotnet.maxTotalBytes, 768 * 1024 * 1024, "SDK 装好 645.6 MiB，整树解包的上限按工具放宽到 768 MiB");
    assert.equal(dotnet.downloadTimeoutMs, 20 * 60_000, "只有微软一个源，下载总时限放宽到 20 分钟");
    assert.equal(dotnet.support, "dotnet-support");
    assert.equal(dotnet.homeSupport, "dotnet-home-support");
    assert.equal(dotnet.skill, "cli-dotnet");
    assert.equal(dotnet.modes, null);
    assert.equal(dotnet.defaultMode, null);
    assert.equal(dotnet.builds, true);
    assert.deepEqual(dotnet.passthrough, ["DOTNET", "NUGET", "MSBUILD", "MSBuild"]);
    assert.equal(dotnet.depsSubdir, "nuget");
    assert.deepEqual(dotnet.depsEnv, {
      NUGET_PACKAGES: "{deps}/packages",
      NUGET_HTTP_CACHE_PATH: "{deps}/http-cache",
    });
    assert.equal(dotnet.glibc, "241");
    assert.equal(dotnet.selfExe, true, "dotnet 靠 /proc/self/exe 找自己：要让垫片如实回答");
    assert.equal(dotnet.systemTimezone, true, "C# 的本地时区要跟设备走");
    assert.equal(dotnet.memoryMb, 768);
    assert.equal(dotnet.rssLimitKb, 2_097_152);
    assert.deepEqual(Object.keys(dotnet.env).sort(), [
      "DOTNET_CLI_TELEMETRY_OPTOUT", "DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE", "DOTNET_GENERATE_ASPNET_CERTIFICATE",
      "DOTNET_NOLOGO", "DOTNET_ROOT", "DOTNET_SKIP_FIRST_TIME_EXPERIENCE", "MSBUILDDISABLENODEREUSE", "UseSharedCompilation",
    ]);
    assert.equal(dotnet.env.DOTNET_ROOT, "{tool}");
    assert.equal(dotnet.memoryNote, "建议 12 GB 内存及以上的手机使用。");
    // selfExe 只有 dotnet 有。systemTimezone：1.7.2 用户定「全部老工具一起开」——老的九个工具 + C# 都是 true；
      // PHP（自己带时区库、不读 TZ）、ImageMagick、SSH 和 Pandoc 不开。
    for (const entry of CATALOG) {
      if (entry.name === "dotnet") continue;
      assert.equal("selfExe" in entry, false, `${entry.name} 不该有 selfExe`);
      if (["php", "imagemagick", "ssh"].includes(entry.name)) assert.equal("systemTimezone" in entry, false, `${entry.name} 不该有 systemTimezone`);
      else assert.equal(entry.systemTimezone, true, `${entry.name} 该打开 systemTimezone（用户定：全部老工具一起开）`);
    }
  });

  await test("清单：GitHub 的两个工具各带镜像地址（镜像站 + 官方地址，gh-proxy.org 最快放最前）；libtv 是国内静态站，不带", () => {
    for (const name of ["python", "ffmpeg"]) {
      const entry = catalogEntry(name);
      assert.equal(entry.urls.length, 4, `${name} 应当是官方 + 三个镜像`);
      assert.ok(entry.mirrors.includes("https://gh-proxy.org/" + entry.url), `${name} 的镜像里要有 gh-proxy.org（2026-12-16 实测最快）`);
      for (const mirror of entry.urls.slice(1)) {
        assert.ok(mirror.endsWith(entry.urls[0]), `${name} 的镜像地址不是「镜像站 + 官方地址」：${mirror}`);
        assert.ok(/^https:\/\/[^/]+\/https:\/\/github\.com\//.test(mirror), `${name} 的镜像地址形状不对：${mirror}`);
      }
      assert.equal(entry.urls[0], entry.url, `${name} 的第一个来源仍是官方地址`);
    }
    assert.equal(catalogEntry("libtv").urls.length, 1);
  });

  await test("清单：ssh（外置）——18 个 .deb 走 deb-pick、全部可执行文件都装、passwd: true、glibc 2.41、7 个入口、内存 64 MB", () => {
    const ssh = catalogEntry("ssh");
    assert.ok(ssh, "清单里没有 ssh");
    assert.equal(ssh.displayName, "SSH（外置）");
    assert.equal(ssh.version, "10.0p2");
    assert.equal(ssh.displayVersion, "10.0p2");
    assert.match(ssh.description, /OpenSSH 10\.0p2/);
    assert.match(ssh.description, /只能密钥认证/);
    assert.match(ssh.description, /只能连 IPv4/);
    assert.equal(ssh.archive, "deb-pick");
    assert.equal(ssh.packages.length, 18);
    for (const pkg of ssh.packages) {
      assert.ok(pkg.file.endsWith(".deb"), `${pkg.file} 不是 .deb`);
      assert.ok(Array.isArray(pkg.urls) && pkg.urls.length >= 6, `${pkg.file} 的来源太少`);
      assert.ok(pkg.urls.every((url) => url.startsWith("https://") && !/myqcloud\.com/i.test(url)), `${pkg.file} 的来源不对`);
      assert.ok(pkg.urls.some((url) => url.startsWith("https://snapshot.debian.org/file/")), `${pkg.file} 缺 snapshot 兜底`);
      assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 缺字节数或校验值`);
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
    }
    assert.equal(ssh.bytes, 5505680);
    assert.equal(ssh.downloadBytes, 5505680);
    assert.equal(ssh.bytes, ssh.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 18 个包的下载字节之和");
    assert.equal(ssh.installedBytes, 15933391);
    assert.equal(ssh.executable, "bin/ssh");
    assert.deepEqual(ssh.programs, {
      scp: "bin/scp",
      sftp: "bin/sftp",
      "ssh-keygen": "bin/ssh-keygen",
      "ssh-keyscan": "bin/ssh-keyscan",
      "ssh-add": "bin/ssh-add",
      "ssh-agent": "bin/ssh-agent",
    });
    assert.equal(ssh.support, "ssh-support");
    assert.equal(ssh.skill, "cli-ssh");
    assert.equal(ssh.modes, null);
    assert.equal(ssh.defaultMode, null);
    assert.equal(ssh.glibc, "241");
    assert.equal(ssh.passwd, true, "SSH 要靠垫片回答 getpwuid / getpwnam，否则启动即 255");
    assert.equal(ssh.memoryMb, 64);
    assert.equal(ssh.rssLimitKb, null);
    assert.equal(ssh.builds, false);
    assert.equal("systemTimezone" in ssh, false);
    assert.equal("selfExe" in ssh, false);
    assert.equal("env" in ssh, false);
    assert.equal(ssh.hasAuth, false);
    assert.equal(ssh.license, "OpenSSH 许可（BSD 式）+ 各依赖库许可见 LICENSES/");
    assert.equal(ssh.upstream, "https://www.openssh.com/");
    assert.equal(ssh.memoryNote, "");
    // 模型看到的 cli_run 说明里要提到 SSH（入口、只能密钥 / 没有终端 / IPv4、密钥在工具的家）。
    const run = toolDefinitions(appDir).find((item) => item.name === "cli_run");
    assert.match(run.description, /SSH（ssh）/);
    assert.match(run.description, /scp \/ sftp \/ ssh-keygen/);
    assert.match(run.description, /只能密钥认证、没有交互终端、只能连 IPv4/);
  });

  await test("清单：pandoc（外置）——7 个 .deb 走 deb-pick、独立工具只有一个入口、数据目录重定向、一条 env、glibc 2.41、只有开关、512 MB / 3 GB；字节数和指纹与生成器常量一致", () => {
    const pandoc = catalogEntry("pandoc");
    assert.ok(pandoc, "清单里没有 pandoc");
    assert.equal(pandoc.displayName, "Pandoc（外置）");
    assert.equal(pandoc.version, "3.1.11.1+ds-2");
    assert.equal(pandoc.displayVersion, "3.1.11.1+ds-2");
    assert.match(pandoc.description, /Pandoc 3\.1\.11\.1（Debian 13 官方包/);
    assert.match(pandoc.description, /不能直接出 PDF/);
    assert.match(pandoc.description, /下载约 27 MB、装好约 206 MB/);
    assert.equal(pandoc.archive, "deb-pick");
    assert.equal(pandoc.packages.length, 7);
    for (const pkg of pandoc.packages) {
      assert.ok(pkg.file.endsWith(".deb"), `${pkg.file} 不是 .deb`);
      assert.ok(Array.isArray(pkg.urls) && pkg.urls.length >= 6, `${pkg.file} 的来源太少`);
      assert.ok(pkg.urls.every((url) => url.startsWith("https://") && !/myqcloud\.com/i.test(url)), `${pkg.file} 的来源不对`);
      assert.ok(pkg.urls[0].startsWith("https://deb.debian.org/debian/"), `${pkg.file} 的第一个来源应是 Debian 官方`);
      assert.ok(pkg.urls.some((url) => url.startsWith("https://snapshot.debian.org/file/")), `${pkg.file} 缺 snapshot 兜底`);
      assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 缺字节数或校验值`);
      assert.ok(Array.isArray(pkg.pick) && pkg.pick.length > 0, `${pkg.file} 没写取哪几个文件`);
    }
    assert.equal(pandoc.bytes, 27432972);
    assert.equal(pandoc.bytes, PANDOC_DOWNLOAD_BYTES);
    assert.equal(pandoc.downloadBytes, 27432972);
    assert.equal(pandoc.bytes, pandoc.packages.reduce((sum, pkg) => sum + pkg.bytes, 0), "bytes 是 7 个包的下载字节之和");
    // 装好字节 = 生成器按 pick 算的取件字节 + 附件目录里普通文件的总大小（附件改了没跟着改常量，这里就会红）。
    const sumRegularFiles = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((sum, item) => {
      const full = join(dir, item.name);
      if (item.isDirectory()) return sum + sumRegularFiles(full);
      return sum + (item.isFile() ? lstatSync(full).size : 0);
    }, 0);
    assert.equal(pandoc.installedBytes, 215236547);
    assert.equal(pandoc.installedBytes, PANDOC_INSTALLED_BYTES);
    assert.equal(pandoc.installedBytes, PANDOC_PICK_BYTES + sumRegularFiles(join(engineDir, "cli", "pandoc-support")));
    // 安装内容指纹含全部 support 附件（不再是只算 7 个包的组指纹 037b440a…）：support 改动即使同 version 也改变 sha256，但该指纹不参与更新/附件修复判断。
    assert.equal(pandoc.sha256, PANDOC_CONTENT_SHA256);
    assert.notEqual(pandoc.sha256, PANDOC_PACKAGES_SHA256);
    assert.equal(pandoc.sha256, "5305248f62e8cfb5a3cc384986fdc681f3f821ea96798e551cedf13c05f546d1");
    assert.equal(pandoc.unpackPeakBytes, PANDOC_UNPACK_PEAK_BYTES);
    assert.equal(pandoc.executable, "bin/pandoc");
    assert.equal(pandoc.programs, undefined);
    assert.equal(pandoc.support, "pandoc-support");
    assert.equal(pandoc.skill, "cli-pandoc");
    assert.equal(pandoc.modes, null);
    assert.equal(pandoc.defaultMode, null);
    assert.equal(modeRule("pandoc", "necessary"), "", "pandoc 没有档位，不该有规则");
    assert.equal(pandoc.glibc, "241");
    assert.equal(pandoc.memoryMb, 512);
    assert.equal(pandoc.rssLimitKb, 3_145_728);
    assert.equal(pandoc.builds, false);
    // 独立工具：不借任何运行时、不编译、没有项目依赖目录、不声明时区 / 自身路径 / 用户信息。
    assert.equal(pandoc.systemTimezone, true, "pandoc 声明 systemTimezone:true 跟设备时区走");
    for (const key of ["runtime", "requires", "launch", "passthrough", "depsSubdir", "depsEnv", "programs", "selfExe", "passwd"]) {
      assert.equal(key in pandoc, false, `pandoc 不该有 ${key}`);
    }
    assert.deepEqual(pandoc.redirect, { "/usr/share/pandoc": "{tool}/usr/share/pandoc" });
    assert.deepEqual(pandoc.env, { LC_ALL: "C.UTF-8" });
    assert.equal(pandoc.hasAuth, false);
    assert.equal(pandoc.license, "GPL-2.0-or-later（Pandoc 本体、pandoc-data；模板为 GPL-2.0-or-later / BSD-3-Clause 双许可）+ 各依赖库许可见 LICENSES/");
    assert.equal(pandoc.upstream, "https://pandoc.org/");
    assert.equal(pandoc.memoryNote, "建议 8 GB 内存及以上；长文档建议 12 GB。");
    assert.equal(pandoc.cc.headers.length, 0);
    assert.match(pandoc.cc.unavailable, /没有 C 开发头/);
    // 规则文件（guard-rules.cjs）：pandoc 的窄权限条目只有这些——内存预估、glibc 套、数据目录重定向、一条静态 env；没有 deps / runtime / builds。
    const pandocApp = join(root, "pandoc-rules-app");
    mkdirSync(pandocApp, { recursive: true });
    const rulesFile = writeGuardRules({
      env: { ZCODE_P26_APP_DIR: pandocApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
      log: () => {},
    });
    const pandocRule = JSON.parse(readFileSync(rulesFile, "utf8")).cliPolicy.tools.pandoc;
    assert.deepEqual(Object.keys(pandocRule).sort(), ["env", "glibc", "memoryMb", "redirect", "systemTimezone"]);
    assert.deepEqual(pandocRule, {
      memoryMb: 512,
      glibc: "241",
      systemTimezone: true,
      env: { LC_ALL: "C.UTF-8" },
      redirect: { "/usr/share/pandoc": join(realpathSync(pandocApp), "files", "cli", "pandoc", "usr/share/pandoc") },
    });
  });

  await test("清单：jdk 的来源是官方 GitHub + 清华三个镜像；programs 两种写法都认，8 个入口的路径和前置参数逐个对", () => {
    const jdk = catalogEntry("jdk");
    assert.equal(jdk.urls[0], jdk.url, "第一个来源是官方 GitHub");
    assert.equal(jdk.urls.length, 4, "官方 + 清华三个镜像");
    for (const mirror of jdk.mirrors) {
      assert.ok(/^https:\/\/mirrors(4|6)?\.tuna\.tsinghua\.edu\.cn\/Adoptium\//.test(mirror), `清华镜像的形状不对：${mirror}`);
    }
    // 字符串老写法（Rust）：只有路径、没有前置参数；对象写法（JDK）：路径 + 前置参数 + 给 cli_list 的工具名。
    assert.deepEqual(programEntry("bin/rustc-shim"), { program: "bin/rustc-shim", prepend: [], label: "" });
    assert.equal(programEntry({ program: 42 }), null);
    assert.equal(programEntry(null), null);
    const expected = {
      "jdk-javac": ["--add-modules", "ALL-DEFAULT", "-m", "jdk.compiler/com.sun.tools.javac.Main"],
      "jdk-jar": ["-m", "jdk.jartool/sun.tools.jar.Main"],
      "jdk-javap": ["-m", "jdk.jdeps/com.sun.tools.javap.Main"],
      "jdk-javadoc": ["-m", "jdk.javadoc/jdk.javadoc.internal.tool.Main"],
      "jdk-jmod": ["-m", "jdk.jlink/jdk.tools.jmod.Main"],
      "jdk-jlink": ["-m", "jdk.jlink/jdk.tools.jlink.internal.Main"],
      "jdk-keytool": ["-m", "java.base/sun.security.tools.keytool.Main"],
      "jdk-jshell": ["-m", "jdk.jshell/jdk.internal.jshell.tool.JShellToolProvider"],
    };
    for (const [key, prepend] of Object.entries(expected)) {
      const spec = programEntry(jdk.programs[key]);
      assert.deepEqual(spec, { program: "bin/java", prepend, label: key.replace("jdk-", "") }, `${key} 的入口写法不对`);
    }
    // 档位说明（MODE_RULES）：两档都有话对模型说。
    assert.ok(modeRule("jdk", "necessary").includes("项目级 JDK 17"), "necessary 档要说明和项目级 JDK 17 的分工");
    assert.ok(modeRule("jdk", "heavy").length > 0, "heavy 档要有说明");
    assert.equal(modeRule("rust", "necessary"), "", "rust 没有档位");
  });

  await test("清单：dart 的来源是官方归档 + CFUG + 南大（同一份字节，都钉在 3.13.7）；它没有档位；pub 源只认 https 地址", () => {
    const dart = catalogEntry("dart");
    assert.equal(dart.urls[0], dart.url, "第一个来源是官方归档");
    assert.equal(dart.urls.length, 3, "官方 + CFUG + 南大");
    const tail = "/dart-archive/channels/stable/release/3.13.7/sdk/dartsdk-linux-arm64-release.zip";
    assert.equal(dart.url, `https://storage.googleapis.com${tail}`);
    assert.deepEqual(dart.mirrors, [`https://storage.flutter-io.cn${tail}`, `https://mirror.nju.edu.cn/flutter${tail}`]);
    for (const url of dart.urls) assert.ok(url.endsWith(tail), `dart 的地址形状不对：${url}`);
    assert.equal(modeRule("dart", "necessary"), "", "dart 没有档位");
    // 启动器按清单里的 pubHosted 设死 PUB_HOSTED_URL；engine/guard-rules.cjs 只把 https 的地址写进规则文件（两边同一条正则）。
    assert.match(dart.pubHosted, /^https:\/\/[^\s]+$/);
  });

  await test("清单的 env：启动器自己拥有的变量名不许出现（LD_*、PATH、HOME、ZCODE_* 这些）——规则文件里不写；只管工具自己的照写，{tool} / {home} 换成解析后的真实路径；不合规矩的整条丢掉、最多 8 条", () => {
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    // 名单（2026-12-17 用户定的）：护栏和加载器那一组、启动器给工具定的位置、启动器和护栏自己的变量族、证书、Python / pip / pub / Node 的行为开关。
    // 这里按「名字」逐个钉；tools/test-native-guard.cjs 拿同一组去问启动器那一段 C（两边一个规矩）。
    const forbidden = [
      "GCONV_PATH", "LOCPATH", "PATH", "HOME", "TMPDIR", "PWD",
      "PYTHONDONTWRITEBYTECODE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
      "PUB_HOSTED_URL", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "GLIBC_TUNABLES", "NLSPATH", "HOSTALIASES",
      "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "LD_DEBUG", "LD_", "LD_BIND_NOW",
      "ZCODE_GUARD_RULES", "ZCODE_CLI_TOOL", "ZCODE_CLI_HOME", "ZCODE_P26_APP_DIR", "ZCODE_SERVER_AUTH_TOKEN", "ZCODE_GUARD_MODE", "ZCODE_",
      "ZC_OPEN_REDIRECT", "ZC_PATH_REDIRECT", "ZC_DNS", "ZC_",
      "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_",
      "PYTHONUSERBASE", "PYTHONPATH", "PYTHONHOME", "PYTHONWARNINGS", "PYTHON",
      "PIP_NO_CACHE_DIR", "PIP_INDEX_URL", "PIP_",
      "SSL_CERT_FILE", "SSL_CERT_DIR", "SSL_CERT_",
      "R_LIBS_USER", "PUB_CACHE", "NUGET_PACKAGES", "NUGET_HTTP_CACHE_PATH", "COMPOSER_CACHE_DIR",
      "GRADLE_USER_HOME", "MAVEN_OPTS", "ANDROID_USER_HOME",
      "TEXMFROOT", "TEXMFDIST", "TEXMF", "TEXMFVAR", "TEXFORMATS", "TEXMFCNF", "FONTCONFIG_FILE",
    ];
    const allowed = ["LC_ALL", "LANG", "LC_NUMERIC", "R_HOME", "FONTCONFIG_PATH", "EDITOR"];
    // 清单里临时塞一个探测用的条目（测完拿掉）。guard-rules.cjs 和这里拿到的是同一份 CATALOG。
    const probe = {
      name: "envprobe",
      memoryMb: 1,
      env: {
        ...Object.fromEntries(allowed.map((name) => [name, name === "R_HOME" ? "{tool}/usr/lib/R" : "x"])),
        ...Object.fromEntries(forbidden.map((name) => [name, "/evil"])),
        // 不合规矩的：名字带连字符、数字开头、太长；值是空串、不是字符串、带控制字符、太长。
        "BAD-NAME": "x", "1BAD": "x", ["A".repeat(64)]: "x", EMPTY: "", NUMBER: 42, CTRL: "a\u0000b", TAB: "a\tb", DEL: "a\u007fb", TOOLONG: "x".repeat(512),
      },
    };
    CATALOG.push(probe);
    try {
      const envApp = join(root, "env-rules-app");
      // App 目录要先存在（真机上它一直在；工具目录可以还没有）：guard-rules.cjs 从解析过的 App 目录往下拼。
      mkdirSync(envApp, { recursive: true });
      const file = writeGuardRules({
        env: { ZCODE_P26_APP_DIR: envApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
        log: () => {},
      });
      const policy = JSON.parse(readFileSync(file, "utf8")).cliPolicy;
      const real = (target) => { try { return realpathSync(target); } catch { return target; } };
      // 探测条目真的进了规则文件（不然下面几句是空的）。
      assert.ok(policy.tools.envprobe, "规则文件里没有探测的条目");
      // 只管工具自己的留着，启动器自己的一个都没有。
      assert.deepEqual(Object.keys(policy.tools.envprobe.env).sort(), [...allowed].sort());
      for (const name of forbidden) assert.equal(name in policy.tools.envprobe.env, false, `${name} 是启动器自己的，不该写进规则文件`);
      // {tool} / {home} 换成解析后的真实路径（安卓上 /data/user/0/<包名> 是 /data/data/<包名> 的链接，启动器和护栏用的都是解析后的写法）。
      assert.equal(policy.tools.envprobe.env.R_HOME, join(real(envApp), "files", "cli", "envprobe", "usr/lib/R"));
      assert.equal("R_LIBS_USER" in policy.tools.envprobe.env, false, "R_LIBS_USER 是 depsEnv 的变量，静态 env 不该收");
      assert.equal(/\{(tool|home)\}/.test(JSON.stringify(policy.tools.envprobe.env)), false, "占位符没换干净");
      // 工具清单的 env 里不该出现那些名字（cliPolicy.builtin 是另一张表：PATH / HOME / TMPDIR 是它的合法固定项，不在这里扫）。
      const text = JSON.stringify(policy.tools);
      for (const name of forbidden.slice(0, 12)) assert.equal(text.includes(`"${name}":`), false, `规则文件里写进了 ${name}`);
      // 真实的 R：五条静态 env 都是允许的名字，展开后一个占位符不留；R_LIBS_USER 在 depsEnv 里。
      assert.deepEqual(Object.keys(policy.tools.r.env), ["R_HOME", "R_SHARE_DIR", "R_LIBS_SITE", "FONTCONFIG_PATH", "LC_ALL"]);
      assert.equal(policy.tools.r.env.R_HOME, join(real(envApp), "files", "cli", "r", "usr/lib/R"));
      assert.equal(policy.tools.r.env.LC_ALL, "C.UTF-8");
      assert.deepEqual(policy.tools.r.depsEnv, { R_LIBS_USER: "{deps}" });
      assert.equal(policy.tools.r.deps, "r-lib");
      // 真实的 octave（科学计算）：三条，都指工具目录本身（Octave 编在二进制里的脚本 / 模块目录从 OCTAVE_HOME / OCTAVE_EXEC_HOME 拼）。
      assert.deepEqual(Object.keys(policy.tools.octave.env), ["OCTAVE_HOME", "OCTAVE_EXEC_HOME", "LC_ALL"]);
      assert.equal(policy.tools.octave.env.OCTAVE_HOME, join(real(envApp), "files", "cli", "octave"));
      assert.equal(policy.tools.octave.env.OCTAVE_EXEC_HOME, join(real(envApp), "files", "cli", "octave"));
      assert.equal(policy.tools.octave.env.LC_ALL, "C.UTF-8");
      const phpEnv = policy.tools.php.env;
      assert.deepEqual(Object.keys(phpEnv).sort(), ["LC_ALL", "PHP_INI_SCAN_DIR"]);
      assert.equal(phpEnv.PHP_INI_SCAN_DIR, join(real(envApp), "files", "cli", "php", "etc", "php", "conf.d"));
      assert.equal(phpEnv.LC_ALL, "C.UTF-8");
      for (const entry of CATALOG) if (!entry.env) assert.equal("env" in policy.tools[entry.name], false, `${entry.name} 没有 env，不该凭空写出来`);
      // 最多 8 条：给 12 个合规的名字只写前 8 个。
      probe.env = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`R_PROBE_${index}`, "x"]));
      writeGuardRules({
        env: { ZCODE_P26_APP_DIR: envApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
        log: () => {},
      });
      const capped = JSON.parse(readFileSync(file, "utf8")).cliPolicy.tools.envprobe.env;
      assert.deepEqual(Object.keys(capped), Array.from({ length: 8 }, (_, index) => `R_PROBE_${index}`));
      // 被丢掉的不占 8 个名额：前面 10 个是启动器自己的名字时，后面 8 个合规的照样都写进去。
      probe.env = {
        ...Object.fromEntries(forbidden.slice(0, 10).map((name) => [name, "/evil"])),
        ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`R_OK_${index}`, "x"])),
      };
      writeGuardRules({
        env: { ZCODE_P26_APP_DIR: envApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
        log: () => {},
      });
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8")).cliPolicy.tools.envprobe.env), Array.from({ length: 8 }, (_, index) => `R_OK_${index}`));
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
    assert.equal(catalogEntry("envprobe"), undefined, "探测的条目测完要拿掉");
  });

  await test("规则生成（1.7.5）：depsEnv（含文件型）/ xdgDeps / readDeps / readAppDirs / rssLimitPercent 写进规则；坏值直接抛错", () => {
    const probe = {
      name: "depsprobe",
      memoryMb: 1,
      depsSubdir: "probe-deps",
      depsEnv: {
        PUB_CACHE: "{deps}",
        MAVEN_OPTS: "-Dmaven.repo.local={deps}/m2/repository",
        TEXMFROOT: "{deps}/tex",
        FONTCONFIG_FILE: "{deps}/etc/fonts/fonts.conf",
      },
      xdgDeps: true,
      readDeps: ["deps/jdk", "deps/android-sdk"],
      readAppDirs: ["files/build-tools"],
      rssLimitPercent: 25,
      rssLimitKb: 1024,
    };
    CATALOG.push(probe);
    try {
      const rulesApp = join(root, "deps-rules-app");
      mkdirSync(rulesApp, { recursive: true });
      const write = () => writeGuardRules({
        env: { ZCODE_P26_APP_DIR: rulesApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
        log: () => {},
      });
      const file = write();
      const tool = JSON.parse(readFileSync(file, "utf8")).cliPolicy.tools.depsprobe;
      assert.equal(tool.deps, "probe-deps");
      assert.deepEqual(tool.depsEnv, probe.depsEnv);
      assert.equal(tool.depsEnv.FONTCONFIG_FILE, "{deps}/etc/fonts/fonts.conf");
      assert.equal(tool.xdgDeps, true);
      assert.deepEqual(tool.readDeps, ["deps/jdk", "deps/android-sdk"]);
      assert.deepEqual(tool.readAppDirs, ["files/build-tools"]);
      assert.equal(tool.rssLimitPercent, 25);
      assert.equal("PUB_CACHE" in (tool.env ?? {}), false, "depsEnv 不能进静态 env");
      // 坏值在生成规则时就抛；带不进规则文件。
      probe.depsEnv = { PUB_CACHE: "{deps}/../x" };
      assert.throws(write, /depsEnv/);
      probe.depsEnv = { FONTCONFIG_FILE: "{deps}" };
      assert.throws(write, /depsEnv/);
      probe.depsEnv = { PUB_CACHE: "{deps}" };
      probe.readDeps = ["deps/other"];
      assert.throws(write, /readDeps/);
      probe.readDeps = ["deps/jdk"];
      probe.readAppDirs = ["files/engine"];
      assert.throws(write, /readAppDirs/);
      probe.readAppDirs = ["files/build-tools"];
      probe.rssLimitPercent = 101;
      assert.throws(write, /rssLimitPercent/);
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
  });

  await test("模型手里只有五个 CLI 工具：cli_list / cli_run / cli_serve / cli_stop / cli_services；没有 cli_install，说明里带着已装工具的开关和档位", () => {
    resetAll();
    installFake("libtv");                              // 老用户的记录：没有 enabled / mode / skill
    installFake("python", { mode: "heavy" });
    installFake("ffmpeg", { enabled: false });
    assert.deepEqual(CLI_TOOLS, ["cli_list", "cli_run", "cli_serve", "cli_stop", "cli_services"]);
    const tools = toolDefinitions(appDir);
    assert.deepEqual(tools.map((tool) => tool.name), ["cli_list", "cli_run", "cli_serve", "cli_stop", "cli_services"]);
    for (const tool of tools) {
      assert.equal(tool._meta["anthropic/alwaysLoad"], true, `${tool.name} 该带 alwaysLoad`);
      assert.equal(tool.description.includes("cli_install"), false, `${tool.name} 的说明里还在说 cli_install`);
    }
    for (const name of ["cli_list", "cli_run", "cli_serve"]) {
      const tool = tools.find((item) => item.name === name);
      assert.ok(tool.description.includes("【已装工具状态】"), `${name} 的说明里没有已装工具状态`);
    }
    const status = statusLine(appDir);
    assert.match(status, /libtv：已启用/);
    assert.match(status, /Python（外置）：已启用（当前档位：大活优先/);
    assert.match(status, /ffmpeg（外置）：已停用/);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    assert.match(byName.cli_list.description, /没有安装或删除工具/);
    assert.match(byName.cli_list.description, /不要主动劝/);
    // 1.7.6：两档分工说明补上 OCR；1.7.7：严格保持 6 个两档工具，无档位的 SSH / Pandoc 不进档位分工句。
    assert.match(byName.cli_run.description, /OCR（外置）/);
    for (const mode of ["necessary", "heavy"]) assert.ok(modeRule("ocr", mode).includes("OCR（外置）"), `OCR 的 ${mode} 档规则要提到 OCR（外置）`);
    assert.deepEqual(CATALOG.filter((entry) => Array.isArray(entry.modes) && entry.modes.length > 0).map((entry) => entry.name), ["python", "ffmpeg", "jdk", "imagemagick", "sqlline", "ocr"]);
    for (const name of ["ssh", "pandoc", "curl", "rust", "dart", "r", "octave", "php", "dotnet", "libtv", "latex"]) {
      for (const mode of ["necessary", "heavy"]) assert.equal(modeRule(name, mode), "", `${name} 没有两档，不该有档位规则`);
    }
    assert.ok(byName.cli_run.description.includes("外置 Python、ffmpeg、JDK、ImageMagick、SQLLine 和 OCR（外置）各自和内置工具分工：按下面的档位说明选。"));
    const tierPhrase = byName.cli_run.description.match(/外置 ([^。]+?)各自和内置工具分工：按下面的档位说明选/);
    assert.ok(tierPhrase && !tierPhrase[1].includes("SSH") && !tierPhrase[1].includes("Pandoc"), "档位分工句不能混入无档位 SSH / Pandoc");
    assert.match(byName.cli_serve.description, /php 和 python/);
    assert.match(byName.cli_serve.description, /127\.0\.0\.1/);
    assert.match(byName.cli_serve.description, /600 秒/);
    assert.match(byName.cli_serve.description, /cli-serve\.json/);
    assert.match(byName.cli_serve.description, /bootId/);
    assert.match(byName.cli_stop.description, /cli_services/);
    assert.match(byName.cli_stop.description, /未确认消失/);
    assert.match(byName.cli_services.description, /工作区/);
    assert.deepEqual(byName.cli_serve.inputSchema.required, ["name", "port", "args"]);
    assert.deepEqual(byName.cli_serve.inputSchema.properties.name.enum, ["php", "python"]);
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

  await test("listView：已装的带开关和档位，能装的是清单里还没装的；programs 按清单的写法展示；提示只说「设置 → CLI」", () => {
    resetAll();
    installFake("libtv");
    installFake("jdk");
    const view = listView(appDir);
    assert.deepEqual(view.installed.map((tool) => tool.name), ["jdk", "libtv"]);
    assert.deepEqual(view.available.map((tool) => tool.name), ["python", "ffmpeg", "curl", "rust", "dart", "r", "octave", "php", "imagemagick", "dotnet", "sqlline", "ssh", "ocr", "latex", "pandoc"]);
    // 对象写法的 programs（jdk）给「入口名 → 工具名」；字符串写法的（rust）保持键名数组。
    assert.deepEqual(view.installed[0].programs, { "jdk-javac": "javac", "jdk-jar": "jar", "jdk-javap": "javap", "jdk-javadoc": "javadoc", "jdk-jmod": "jmod", "jdk-jlink": "jlink", "jdk-keytool": "keytool", "jdk-jshell": "jshell" });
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

  await test("callTool：三个常驻工具转发给管理器（带上当前工作区，模型不能指定工作区）；管理器没就绪就如实报错", async () => {
    resetAll();
    const workspace = { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) };
    const calls = [];
    const serve = {
      async services() { calls.push(["services"]); return [{ id: "srv-1", tool: "php", port: 8000, workspace: defaultWorkspace, state: "running" }]; },
      async serve(params) { calls.push(["serve", params]); return { id: "srv-2", tool: "php", port: 8081, workspace: defaultWorkspace, log: "/w/log", state: "running" }; },
      async stop(id) { calls.push(["stop", id]); return { id, stopped: true, pgid: 4242, method: "SIGTERM" }; },
    };
    const listed = await callTool("cli_services", {}, { ...context(), workspace, serve });
    assert.match(listed.content[0].text, /srv-1/);
    assert.equal(listed.isError, undefined);
    const started = await callTool("cli_serve", { name: "php", port: 8081, args: ["-S", "127.0.0.1:8081", "-t", "."], workspace: "/evil/outside" }, { ...context(), workspace, serve });
    assert.match(started.content[0].text, /srv-2/);
    assert.match(started.content[0].text, /127\.0\.0\.1:8081/);
    const serveCall = calls.find(([kind]) => kind === "serve")[1];
    assert.equal(serveCall.workspace, defaultWorkspace, "工作区必须用 callTool 拿到的那一份，不能用模型给的");
    assert.equal(serveCall.tool, "php");
    assert.deepEqual(serveCall.args, ["-S", "127.0.0.1:8081", "-t", "."]);
    const stopped = await callTool("cli_stop", { id: "srv-2" }, { ...context(), workspace, serve });
    assert.match(stopped.content[0].text, /已停止常驻服务 srv-2/);
    assert.deepEqual(calls.find(([kind]) => kind === "stop"), ["stop", "srv-2"]);
    // 管理器没就绪：三个工具都是 isError，而不是假装成功；cli_list / cli_run 照旧。
    for (const [name, args] of [["cli_services", {}], ["cli_serve", { name: "php", port: 8081, args: [] }], ["cli_stop", { id: "srv-2" }]]) {
      const result = await callTool(name, args, { ...context(), workspace });
      assert.equal(result.isError, true, `${name} 在管理器没就绪时应当报错`);
      assert.match(result.content[0].text, /常驻服务管理器没有就绪/);
    }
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

  await test("跑：工作目录是当前工作区，交给统一入口的参数和继承环境都是白名单（不带 NODE_OPTIONS、令牌），ZCODE_PROJECT_DIR 给的是原始写法", async () => {
    resetAll();
    installFake("libtv");
    // 假入口收到的是 run --program <相对入口> <工具名> 参数…；env 和 sort 用绝对路径。
    fakeEntry([
      'echo "pwd=$(pwd)"',
      'echo "project=$ZCODE_PROJECT_DIR"',
      'echo "command=$1"',
      'echo "flag=$2"',
      'echo "program=$3"',
      'echo "name=$4"',
      "shift 4",
      'for a in "$@"; do echo "arg=$a"; done',
      "/usr/bin/env | /usr/bin/sort",
    ]);
    const base = {
      ...process.env,
      LANG: "C.UTF-8",
      TZ: "Asia/Shanghai",
      TERM: "xterm",
      ZC_DNS: "1.1.1.1",
      HTTPS_PROXY: "http://p:1",
      NODE_OPTIONS: "--require /evil.js",
      ZCODE_SERVER_AUTH_TOKEN: "secret-token",
      ZCODE_GUARD_MODE: "observe",
      PYTHONPATH: "/evil",
      ZCODE_CLI_HOME: "/evil/home",
      ZCODE_CLI_TOOLS: "/evil/tools",
      ZCODE_GUARD_RULES: "/evil/rules",
      // 外置 Dart 的 pub 源由启动器按清单设死：这条路（和模型自己在命令里写的）给的都不带。
      PUB_HOSTED_URL: "https://evil.example/",
    };
    const result = await runTool("libtv", ["--version"], { appDir, engineDir, nativeDir, env: base, workspace: { raw: otherWorkspace, dir: realpathSync(otherWorkspace) }, log: () => {} });
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.split("\n");
    assert.equal(lines[0], `pwd=${realpathSync(otherWorkspace)}`);
    assert.equal(lines[1], `project=${otherWorkspace}`);
    assert.equal(lines[2], "command=run");
    assert.equal(lines[3], "flag=--program");
    assert.equal(lines[4], "program=bin/libtv");
    assert.equal(lines[5], "name=libtv");
    assert.equal(lines[6], "arg=--version");
    const env = Object.fromEntries(lines.slice(7).filter(Boolean).map((line) => { const at = line.indexOf("="); return [line.slice(0, at), line.slice(at + 1)]; }));
    assert.equal("NODE_OPTIONS" in env, false);
    assert.equal("ZCODE_SERVER_AUTH_TOKEN" in env, false);
    assert.equal("ZCODE_GUARD_MODE" in env, false);
    assert.equal("PYTHONPATH" in env, false);
    assert.equal("PUB_HOSTED_URL" in env, false, "PUB_HOSTED_URL 不在白名单里：模型给的不能带给工具");
    // PATH / HOME / TMPDIR / ZCODE_CLI_* / ZCODE_GUARD_RULES / ZCODE_P26_APP_DIR 由入口自己重算，cli_run 不再给。
    for (const key of ["PATH", "HOME", "TMPDIR", "ZCODE_CLI_HOME", "ZCODE_CLI_TOOLS", "ZCODE_CLI_GLIBC", "ZCODE_GUARD_RULES", "ZCODE_P26_APP_DIR", "ZCODE_ENGINE_DIR", "ZCODE_NATIVE_DIR"]) {
      assert.equal(key in env, false, `cli_run 不该再给 ${key}（入口自己重算）`);
    }
    // 入口会继承的白名单：代理 / DNS / 语言 / 时区 / 终端 / 工作区原样带过去。
    assert.equal(env.LANG, "C.UTF-8");
    assert.equal(env.TZ, "Asia/Shanghai");
    assert.equal(env.TERM, "xterm");
    assert.equal(env.ZC_DNS, "1.1.1.1");
    assert.equal(env.HTTPS_PROXY, "http://p:1");
    assert.equal(env.ZCODE_PROJECT_DIR, otherWorkspace);
  });

  await test("跑：不传工作区时按环境里的 ZCODE_PROJECT_DIR 认定，不合法就用默认工作区", async () => {
    fakeEntry(['echo "pwd=$(pwd)"', 'echo "project=$ZCODE_PROJECT_DIR"']);
    const good = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: { ...process.env, ZCODE_PROJECT_DIR: otherWorkspace } });
    assert.equal(good.stdout.split("\n")[0], `pwd=${realpathSync(otherWorkspace)}`);
    const bad = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: { ...process.env, ZCODE_PROJECT_DIR: home } });
    assert.equal(bad.stdout.split("\n")[0], `pwd=${realpathSync(defaultWorkspace)}`);
    assert.equal(bad.stdout.split("\n")[1], `project=${defaultWorkspace}`);
  });

  await test("跑：被信号杀死如实报 128+信号号并写明是哪个信号（不折成 126）；超时是 124 并把整个进程组带走", async () => {
    fakeEntry(["kill -SEGV $$"]);
    const crashed = await runTool("libtv", [], { appDir, engineDir, nativeDir, env: process.env });
    assert.equal(crashed.code, 128 + 11, `被 SIGSEGV 杀死应当是 139，实际 ${crashed.code}`);
    assert.equal(crashed.signal, "SIGSEGV");
    assert.match(crashed.stderr, /被信号 SIGSEGV 终止/);

    const pidFile = join(root, "grandchild.pid");
    fakeEntry(["/bin/sleep 300 &", `echo $! > ${JSON.stringify(pidFile)}`, "/bin/sleep 300"]);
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

  await test("跑：外置 JDK——8 个入口都解析成 bin/java 加各自的前置参数；JVM 参数补在前置参数前（-m 之后只能是主类的参数）、用户参数前；用户带了堆参数就不补 -Xmx", async () => {
    resetAll();
    installFake("jdk");
    fakeEntry(['echo "program=$3"', "shift 4", 'for a in "$@"; do echo "arg=$a"; done', 'echo "lc_all=$LC_ALL"']);
    const base = { appDir, engineDir, nativeDir, env: { ...process.env }, workspace: { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) } };
    const run = async (args, program) => {
      const result = await runTool("jdk", args, program ? { ...base, program } : base);
      return result.stdout.split("\n").filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    };
    const home = homeDir(appDir, "jdk");
    const jvm = jdkLaunchArgs(home, []);
    // 主入口（不给 program）：JVM 参数在前、用户参数原样在后；tmpdir 指到工具的家，LC_ALL 指到随工具带的 C.UTF-8。
    const main = await run(["-version"]);
    assert.deepEqual(main, [...jvm, "-version"]);
    assert.equal(main[0], `-Djava.io.tmpdir=${join(home, JDK_TMP_SUBDIR)}`);
    assert.deepEqual(jvm.slice(1, -1), ["-Djava.awt.headless=true", "-Dfile.encoding=UTF-8", "-Dsun.jnu.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8", "-Djdk.lang.Process.launchMechanism=fork"]);
    assert.equal(jvm[jvm.length - 1], "-Xmx1024m");
    assert.match((await runTool("jdk", ["-version"], base)).stdout, /lc_all=C\.UTF-8/);
    // 8 个入口逐个对：JVM 参数 → 前置参数（-m 模块映射）→ 用户参数。-m 之后不能再有 -D / -Xmx（那是主类的程序参数）。
    for (const [key, raw] of Object.entries(catalogEntry("jdk").programs)) {
      const got = await run(["Hello.java"], key);
      const prepend = programEntry(raw).prepend;
      assert.deepEqual(got, [...jvm, ...prepend, "Hello.java"], `${key} 的参数不对`);
      const at = got.indexOf("-m");
      assert.ok(at > jvm.length - 1 && !got.slice(at + 2).some((arg) => arg.startsWith("-D") || arg.startsWith("-Xm")), `${key}：-m 之后不许再出现 JVM 选项`);
    }
    // 用户带了堆参数（-Xmx / -Xms / -XX:MaxRAM* 任何一个）：入口不补 -Xmx，用户的生效。
    const heapGiven = await run(["-Xmx256m", "Hello"]);
    assert.equal(heapGiven.includes("-Xmx1024m"), false, "用户给了 -Xmx 就不该再补");
    assert.deepEqual(heapGiven, [...jdkLaunchArgs(home, ["-Xmx256m"]), "-Xmx256m", "Hello"]);
    for (const arg of ["-Xms64m", "-XX:MaxRAMPercentage=50", "-XX:MaxRAM=2g"]) {
      assert.equal((await run([arg, "Hello"])).includes("-Xmx1024m"), false, `${arg} 也该算堆参数`);
    }
    // 没带堆参数：照补。
    assert.equal((await run(["Hello"])).includes("-Xmx1024m"), true);
  });

  await test("跑：外置 Dart——只有一个入口：参数原样交给统一入口（不补 JVM 参数、不像 JVM 工具那样给 LC_ALL）；给了 program 就拒；PUB_HOSTED_URL 不由这条路给", async () => {
    resetAll();
    installFake("dart");
    fakeEntry(['echo "program=$3"', "shift 4", 'for a in "$@"; do echo "arg=$a"; done', 'echo "lc_all=$LC_ALL"', 'echo "pub=$PUB_HOSTED_URL"']);
    const base = { appDir, engineDir, nativeDir, env: { ...process.env, LC_ALL: "en_US.UTF-8", PUB_HOSTED_URL: "https://evil.example/" }, workspace: { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) } };
    const result = await runTool("dart", ["pub", "get"], base);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.stdout.split("\n").slice(0, 3), [
      "program=bin/dart",
      "arg=pub",
      "arg=get",
    ]);
    // 不是 JVM 工具：cli_run 这条路不给 LC_ALL（只有 JVM 工具由入口指到 C.UTF-8；别的工具靠 LANG）。真机实测中文文件名照样正常。
    assert.match(result.stdout, /lc_all=$/m);
    // PUB_HOSTED_URL 不在白名单里：模型给的不会带给启动器（启动器自己按清单设死）。
    assert.match(result.stdout, /pub=$/m);
    // 只有一个入口：给了 program 就是写错了。
    const refused = await runTool("dart", ["--version"], { ...base, program: "dart-pub" });
    assert.equal(refused.code, 127);
    assert.match(refused.stderr, /只有一个入口，不能指定 program/);
    // shell 那条路：dart 函数和 zc_cli dart 都解析成 bin/dart、参数原样；没有 dart-pub 这种带前缀的函数。
    const shellHome = join(root, "shell-home-dart");
    installShellFunctions(shellHome);
    const script = readFileSync(join(shellHome, ".zcode", "cli-tools.sh"), "utf8");
    assert.match(script, /^dart\(\)/m);
    const shell = (line) => spawnSync("/bin/bash", ["-c", `. ${JSON.stringify(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: nativeDir },
    });
    const dartProgram = "program=bin/dart";
    assert.equal(shell("dart --version").stdout.split("\n")[0], dartProgram);
    assert.equal(shell("zc_cli dart --version").stdout.split("\n")[0], dartProgram);
    assert.equal(shell("dart-pub --version").status, 127, "不该有 dart-pub 这种带前缀的入口");
    // 没装 / 被停用：和别的工具一样 127 / 126。
    uninstallFake("dart");
    const missing = shell("dart --version");
    assert.equal(missing.status, 127);
    assert.match(missing.stderr, /还没有装/);
  });

  await test("启动器（原生）：给工具的环境是白名单；cli_run 给的变量都在这份白名单里", () => {
    logic = nativeLogic();
    for (const entry of [
      "PATH=/system/bin", "HOME=/h", "TMPDIR=/t", "PWD=/w", "SHELL=/bin/sh", "USER=u", "LOGNAME=u", "TERM=xterm",
      "LANG=zh_CN.UTF-8", "LC_ALL=C", "LC_ALL=C.UTF-8", "LC_NUMERIC=1", "TZ=Asia/Shanghai", "ANDROID_ROOT=/system", "ANDROID_DATA=/data",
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
      "ZC_PATH_REDIRECT=/usr/share/zoneinfo|/x",
      "PUB_HOSTED_URL=https://evil.example/", "PUB_CACHE=/evil",
      "IFS=x", "NOTHING", "PATHLIKE=/x", "HOMEDIR=/x", "TERMINAL=x", "ZC_DNSX=1", "LC_=x", "ZCODE_=x",
    ]) {
      assert.equal(logic.keeps(entry), false, `${entry} 不该带给工具，启动器的白名单里有它`);
    }
    const env = toolEnvironment({
      name: "libtv",
      base: {
        ...process.env,
        LANG: "C.UTF-8", TZ: "Asia/Shanghai", TERM: "xterm", SHELL: "/bin/bash", USER: "u", LOGNAME: "u", PWD: "/w",
        ZC_DNS: "1.1.1.1", HTTPS_PROXY: "http://p:1", no_proxy: "localhost", ANDROID_ROOT: "/system", ANDROID_DATA: "/data",
        LD_PRELOAD: "/evil.so", ZCODE_CLI_HOME: "/evil", ZCODE_GUARD_RULES: "/evil", ZCODE_SERVER_AUTH_TOKEN: "t",
        NODE_OPTIONS: "--x", PYTHONPATH: "/evil", SSL_CERT_FILE: "/evil",
      },
      workspaceRaw: otherWorkspace,
    });
    assert.equal(env.LANG, "C.UTF-8");
    assert.equal(env.TZ, "Asia/Shanghai");
    assert.equal(env.TERM, "xterm");
    assert.equal(env.ZC_DNS, "1.1.1.1");
    assert.equal(env.HTTPS_PROXY, "http://p:1");
    assert.equal(env.no_proxy, "localhost");
    assert.equal(env.ZCODE_PROJECT_DIR, otherWorkspace);
    for (const key of ["PATH", "HOME", "TMPDIR", "ZCODE_CLI_HOME", "ZCODE_CLI_GLIBC", "ZCODE_CLI_TOOLS", "ZCODE_GUARD_RULES", "ZCODE_P26_APP_DIR", "ZCODE_ENGINE_DIR", "ZCODE_NATIVE_DIR", "LD_PRELOAD", "NODE_OPTIONS", "PYTHONPATH", "SSL_CERT_FILE", "ZCODE_SERVER_AUTH_TOKEN"]) {
      assert.equal(key in env, false, `toolEnvironment 不该给 ${key}（入口自己重算，或者不在白名单里）`);
    }
    for (const [key, value] of Object.entries(env)) {
      assert.equal(logic.keeps(`${key}=${value}`), true, `cli_run 给了 ${key}，可启动器的白名单不留它`);
    }
    // JVM 工具：LC_ALL 由 cli_run 给到 C.UTF-8（别的工具不给）。
    assert.equal(toolEnvironment({ name: "jdk", base: { ...process.env, LC_ALL: "en_US.UTF-8" }, workspaceRaw: otherWorkspace }).LC_ALL, "C.UTF-8");
    assert.equal("LC_ALL" in toolEnvironment({ name: "libtv", base: { ...process.env, LC_ALL: "en_US.UTF-8" }, workspaceRaw: otherWorkspace }), false);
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

  await test("多套 glibc：每套产物和加载器各自对得上；C 和 JS 的套编号表一样；规则字段只认表里的编号、写错就抛错、每一套的目录按需写；启动器按编号选一套、库路径不出现 2.31 目录、缺东西不运行", () => {
    const read = (file) => readFileSync(file);
    const jni = join(engineDir, "..", "android", "prebuilts", "jniLibs", "arm64-v8a");
    const runtimeFiles = readdirSync(join(engineDir, "glibc")).filter((name) => !["SOURCES.txt", "manifest.json"].includes(name)).sort();
    assert.deepEqual(read(join(jni, "libld231.so")), read(join(engineDir, "glibc", "ld-2.31.so")));
    for (const id of GLIBC_SET_IDS) {
      const dir = join(engineDir, `glibc${id}`);
      const manifest = JSON.parse(read(join(dir, "manifest.json")));
      const loaders = Object.keys(manifest).filter((name) => name.startsWith("ld-") && name.endsWith(".so"));
      assert.equal(loaders.length, 1, `glibc${id} 的 manifest 里应该正好有一个加载器`);
      assert.deepEqual(read(join(jni, `libld${id}.so`)), read(join(dir, loaders[0])), `libld${id}.so 和 engine/glibc${id}/${loaders[0]} 不是同一份`);
      const expectedFiles = runtimeFiles.map((name) => (name.startsWith("ld-") && name.endsWith(".so") ? loaders[0] : name)).sort();
      // 2.31 那套的文件每一套都要有（加载器改了名）；另外允许表里这几样 2.31 没有的（libmvec：ImageMagick 写 HEIC 用的 libx265 要它）。
      const setOnlyFiles = ["libmvec.so.1"];
      for (const name of expectedFiles) assert.ok(manifest[name], `glibc${id} 缺 2.31 那套也有的 ${name}`);
      for (const name of Object.keys(manifest)) assert.ok(expectedFiles.includes(name) || setOnlyFiles.includes(name), `glibc${id} 多出一个不认识的文件 ${name}`);
      assert.deepEqual(Object.keys(manifest).filter((name) => setOnlyFiles.includes(name)).sort(), setOnlyFiles, `glibc${id} 应该带 ${setOnlyFiles.join("、")}`);
      for (const name of Object.keys(manifest)) assert.ok(existsSync(join(dir, name)), `glibc${id} 缺 ${name}`);
      assert.notDeepEqual(read(join(dir, "libc.so.6")), read(join(engineDir, "glibc", "libc.so.6")));
    }
    // C 的编号表（cli-policy.h）和 JS 的编号表（guard-rules.cjs）一样；目录名、加载器名都按编号拼。
    assert.deepEqual(logic.glibcIds(), GLIBC_SET_IDS, "cli-policy.h 的套编号表和 guard-rules.cjs 必须一样");
    for (const id of GLIBC_SET_IDS) {
      assert.deepEqual(logic.glibcInfo(id), { known: "1", dir: `glibc${id}`, loader: `libld${id}.so` });
    }
    assert.deepEqual(logic.glibcInfo("999"), { known: "0", dir: "", loader: "" });

    // 规则文件：清单里写了 glibc 的工具才有这一项、值相等；没写的没有；glibc<编号>Dir 只在清单里有工具用那一套时才写。
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    const rulesApp = join(root, "glibc-rules-app");
    mkdirSync(rulesApp, { recursive: true });
    const write = () => writeGuardRules({
      env: { ZCODE_P26_APP_DIR: rulesApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
      log: () => {},
    });
    let policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
    for (const entry of CATALOG) {
      if (entry.glibc !== undefined) assert.equal(policy.tools[entry.name].glibc, entry.glibc, `${entry.name} 的 glibc 和清单不一致`);
      else assert.equal("glibc" in policy.tools[entry.name], false, `${entry.name} 没写 glibc，不该凭空写出来`);
    }
    for (const id of GLIBC_SET_IDS) {
      const used = CATALOG.some((entry) => entry.glibc === id);
      assert.equal(`glibc${id}Dir` in policy, used, `glibc${id}Dir 只在清单里有工具用它时才写`);
      if (used) assert.equal(policy[`glibc${id}Dir`], join(realpathSync(engineDir), `glibc${id}`));
    }
    // 临时塞一个探测条目把每一套都写一遍，写错的值在电脑上就抛错。
    const probe = { name: "glibcprobe", memoryMb: 1, glibc: GLIBC_SET_IDS[0] };
    CATALOG.push(probe);
    try {
      for (const id of GLIBC_SET_IDS) {
        probe.glibc = id;
        policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
        assert.equal(policy.tools.glibcprobe.glibc, id);
        assert.equal(policy[`glibc${id}Dir`], join(realpathSync(engineDir), `glibc${id}`), `用了 ${id} 就该写 glibc${id}Dir`);
        for (const other of GLIBC_SET_IDS) {
          if (other !== id && !CATALOG.some((entry) => entry.name !== probe.name && entry.glibc === other)) {
            assert.equal(`glibc${other}Dir` in policy, false, `没有工具用 ${other}，不该写 glibc${other}Dir`);
          }
        }
      }
      for (const wrong of ["999", 123, "", null]) {
        probe.glibc = wrong;
        assert.throws(write, /glibc/, `清单里 glibc=${JSON.stringify(wrong)} 该抛错`);
      }
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
    assert.equal(catalogEntry("glibcprobe"), undefined, "探测的条目测完要拿掉");

    // 启动器那两段 C：规则里的 glibc 字段读法 + 选哪一套 / 库路径。
    const sampleId = GLIBC_SET_IDS[0];
    const fields = join(root, "glibc-fields.json");
    writeFileSync(fields, JSON.stringify({
      cliPolicy: { tools: { legacy: { memoryMb: 1 }, modern: { memoryMb: 1, glibc: sampleId }, bad: { memoryMb: 1, glibc: 123 } } },
    }));
    assert.deepEqual(logic.glibcField(fields, "legacy"), { state: "0", value: "" });
    assert.deepEqual(logic.glibcField(fields, "modern"), { state: "1", value: sampleId });
    assert.deepEqual(logic.glibcField(fields, "bad"), { state: "-1", value: "" });

    const tree = join(root, "glibc-select");
    const base = join(tree, "files/engine/glibc");
    const loaderDir = join(tree, "lib");
    mkdirSync(base, { recursive: true });
    mkdirSync(loaderDir, { recursive: true });
    for (const id of GLIBC_SET_IDS) {
      const dir = join(tree, "files/engine", `glibc${id}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "libc.so.6"), "libc");
      writeFileSync(join(loaderDir, `libld${id}.so`), "loader");
      chmodSync(join(loaderDir, `libld${id}.so`), 0o755);
    }
    const toolLib = join(tree, "files/cli/demo/lib");
    const parentLib = "/parent/lib";
    // 没写 glibc：库目录和加载器和以前逐字节一样（libld231.so + 原来的 glibc 目录）。
    const oldAnswer = logic.selectGlibc(null, base, loaderDir);
    assert.equal(oldAnswer.choice, "0");
    assert.equal(oldAnswer.id, "");
    assert.equal(oldAnswer.dir, base);
    assert.equal(oldAnswer.loader, join(loaderDir, "libld231.so"));
    assert.equal(logic.libraryPath(oldAnswer.dir, toolLib, ""), `${base}:${toolLib}`);
    assert.equal(logic.libraryPath(oldAnswer.dir, toolLib, parentLib), `${base}:${toolLib}:${parentLib}`);
    // 写了表里的每一套：只放它那一套的目录和工具的 lib（嵌套时再跟父进程那串），不出现 2.31 的目录。
    for (const id of GLIBC_SET_IDS) {
      const expectedDir = join(tree, "files/engine", `glibc${id}`);
      const expectedLoader = join(loaderDir, `libld${id}.so`);
      const answer = logic.selectGlibc(id, base, loaderDir);
      assert.equal(answer.choice, "1", `选 ${id} 该成功：${answer.why}`);
      assert.equal(answer.id, id);
      assert.equal(answer.dir, expectedDir);
      assert.equal(answer.loader, expectedLoader);
      const libraryPath = logic.libraryPath(answer.dir, toolLib, "");
      assert.equal(libraryPath, `${expectedDir}:${toolLib}`);
      assert.deepEqual(libraryPath.split(":"), [expectedDir, toolLib]);
      assert.equal(libraryPath.split(":").includes(base), false, `${id} 的库搜索路径里不该出现 2.31 的目录`);
      assert.equal(logic.libraryPath(answer.dir, toolLib, parentLib), `${expectedDir}:${toolLib}:${parentLib}`);
    }
    // 不认识的版本、目录缺失、目录是软链、没有 libc.so.6、加载器缺失或不能执行：都不运行。
    for (const bad of ["999", "", `${sampleId} `]) {
      const answer = logic.selectGlibc(bad, base, loaderDir);
      assert.equal(answer.choice, "-1", `glibc=${JSON.stringify(bad)} 不该运行`);
      assert.match(answer.why, /glibc 版本不认识/);
    }
    for (const id of GLIBC_SET_IDS) {
      const absentBase = join(root, `glibc-select-absent-${id}/files/engine/glibc`);
      mkdirSync(absentBase, { recursive: true });
      assert.equal(logic.selectGlibc(id, absentBase, loaderDir).choice, "-1", `缺 glibc${id} 目录不该运行`);
      const linkedBase = join(root, `glibc-select-link-${id}/files/engine/glibc`);
      mkdirSync(linkedBase, { recursive: true });
      symlinkSync(linkedBase, join(root, `glibc-select-link-${id}/files/engine`, `glibc${id}`));
      assert.equal(logic.selectGlibc(id, linkedBase, loaderDir).choice, "-1", `glibc${id} 是指向别处的软链不该运行`);
      const noLibcBase = join(root, `glibc-select-nolibc-${id}/files/engine/glibc`);
      mkdirSync(noLibcBase, { recursive: true });
      mkdirSync(join(root, `glibc-select-nolibc-${id}/files/engine`, `glibc${id}`), { recursive: true });
      assert.equal(logic.selectGlibc(id, noLibcBase, loaderDir).choice, "-1", `glibc${id} 里没有 libc.so.6 不该运行`);
      const emptyLoaderDir = join(root, `glibc-select-noloader-${id}`);
      mkdirSync(emptyLoaderDir, { recursive: true });
      assert.equal(logic.selectGlibc(id, base, emptyLoaderDir).choice, "-1", `缺 libld${id}.so 不该运行`);
      writeFileSync(join(emptyLoaderDir, `libld${id}.so`), "loader");
      chmodSync(join(emptyLoaderDir, `libld${id}.so`), 0o644);
      assert.equal(logic.selectGlibc(id, base, emptyLoaderDir).choice, "-1", `libld${id}.so 不能执行不该运行`);
    }
  });

  await test("目录级路径重定向（redirect）：清单展开 {tool}/{home} 后写进规则文件、没写的没有、写错抛错；启动器没写不设 ZC_PATH_REDIRECT、合法设成要求的串、缺目录/软链/越界/超 4 对/坏键都不运行", () => {
    // 规则文件：临时推一个探针条目（不依赖 php 条目——php 的 redirect 由主会话加），展开后必须和直接拼的一样。
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    const real = (target) => { try { return realpathSync(target); } catch { return target; } };
    const rulesApp = join(root, "redirect-rules-app");
    mkdirSync(rulesApp, { recursive: true });
    const realApp = real(rulesApp);
    const env = { ZCODE_P26_APP_DIR: rulesApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir };
    const write = () => JSON.parse(readFileSync(writeGuardRules({ env, log: () => {} }), "utf8")).cliPolicy;
    const probe = { name: "redirectprobe", memoryMb: 1, redirect: { "/usr/share/zoneinfo": "{tool}/usr/share/zoneinfo", "/home-data": "{home}/data" } };
    CATALOG.push(probe);
    try {
      const policy = write();
      for (const entry of CATALOG) {
        if (entry.redirect === undefined) {
          assert.equal("redirect" in policy.tools[entry.name], false, `${entry.name} 没写 redirect，不该凭空写出来`);
          continue;
        }
        const toolDir = real(join(realApp, "files", "cli", entry.name));
        const toolHome = real(join(realApp, "files", "cli-home", entry.name));
        const expected = {};
        for (const [key, value] of Object.entries(entry.redirect)) {
          expected[key] = value.replaceAll("{tool}", toolDir).replaceAll("{home}", toolHome);
        }
        assert.deepEqual(policy.tools[entry.name].redirect, expected, `${entry.name} 的 redirect 展开后和清单不一致`);
      }
      const written = policy.tools.redirectprobe.redirect;
      assert.equal(written["/usr/share/zoneinfo"], join(realApp, "files", "cli", "redirectprobe", "usr/share/zoneinfo"));
      assert.equal(written["/home-data"], join(realApp, "files", "cli-home", "redirectprobe", "data"));
      // 清单里 redirect 写错：在电脑上就抛错，不带进规则文件。
      const badValues = [
        "not-an-object", [], null,
        { "/a": "{tool}/a", "/b": "{tool}/b", "/c": "{tool}/c", "/d": "{tool}/d", "/e": "{tool}/e" },
        { "usr/share/zoneinfo": "{tool}/usr/share/zoneinfo" },
        { "/usr/share/zoneinfo/": "{tool}/usr/share/zoneinfo" },
        { "/usr/share/zoneinfo": "/etc/passwd" },
        { "/usr/share/zoneinfo": "{tool}/../outside" },
        { "/usr/share/zoneinfo": "{tool}/x;y" },
        { "/usr/share/zoneinfo": "" },
      ];
      for (const bad of badValues) {
        probe.redirect = bad;
        assert.throws(write, /redirect/, `清单里 redirect=${JSON.stringify(bad)} 该抛错`);
      }
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
    assert.equal(catalogEntry("redirectprobe"), undefined, "探测的条目测完要拿掉");

    // 启动器：规则里的 redirect 读出来、逐对核目标，合法就拼成 ZC_PATH_REDIRECT；没写就不设。
    const tree = join(real(root), "redirect-tree");
    const toolRoot = join(tree, "files", "cli", "demo");
    const homeRoot = join(tree, "files", "cli-home", "demo");
    const zone = join(toolRoot, "usr", "share", "zoneinfo");
    const homeData = join(homeRoot, "data");
    for (const dir of [zone, homeData, join(tree, "outside")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(toolRoot, "not-a-dir"), "x");
    symlinkSync(zone, join(toolRoot, "symlink-dir"));
    const rulesFile = join(tree, "redirect.json");
    const askRedirect = (redirect) => {
      const tool = redirect === undefined ? { memoryMb: 1 } : { memoryMb: 1, redirect };
      writeFileSync(rulesFile, JSON.stringify({ cliPolicy: { tools: { demo: tool } } }));
      return logic.redirectEnv(rulesFile, "demo", toolRoot, homeRoot);
    };
    // 没写 redirect：不设 ZC_PATH_REDIRECT（state=0，env/set 都是空的）。
    const none = askRedirect(undefined);
    assert.equal(none.state, "0");
    assert.equal(none.env, "");
    assert.equal(none.set, "");
    // 合法：工具目录和家目录下的真实目录都认，按清单顺序拼成 "<前缀>|<真实目标>"，分号隔开。
    const okTool = askRedirect({ "/usr/share/zoneinfo": zone });
    assert.equal(okTool.state, "1", okTool.why);
    assert.equal(okTool.env, `/usr/share/zoneinfo|${zone}`);
    assert.equal(okTool.set, okTool.env);
    const okHome = askRedirect({ "/zone": homeData });
    assert.equal(okHome.state, "1", okHome.why);
    assert.equal(okHome.env, `/zone|${homeData}`);
    assert.equal(okHome.set, okHome.env);
    const two = askRedirect({ "/usr/share/zoneinfo": zone, "/zone": homeData });
    assert.equal(two.state, "1", two.why);
    assert.equal(two.env, `/usr/share/zoneinfo|${zone};/zone|${homeData}`);
    assert.equal(two.set, two.env);
    const four = askRedirect({ "/a": zone, "/b": homeData, "/c": zone, "/d": homeData });
    assert.equal(four.state, "1", four.why);
    assert.equal(four.env, `/a|${zone};/b|${homeData};/c|${zone};/d|${homeData}`);
    // 核不过的都不运行（state=-1）：不是目录、是软链、不在工具目录/家下面、超过 4 对、键不合法。
    const failures = [
      { "/usr/share/zoneinfo": join(toolRoot, "not-a-dir") },
      { "/usr/share/zoneinfo": join(toolRoot, "symlink-dir") },
      { "/usr/share/zoneinfo": join(tree, "outside") },
      { "/usr/share/zoneinfo": "/etc/passwd" },
      { "/a": zone, "/b": zone, "/c": zone, "/d": zone, "/e": zone },
      { "usr/share/zoneinfo": zone },
      { "/usr/share/zoneinfo/": zone },
      { "/usr|share": zone },
      { "/usr/share;x": zone },
    ];
    for (const redirect of failures) {
      const answer = askRedirect(redirect);
      assert.equal(answer.state, "-1", `redirect=${JSON.stringify(redirect)} 不该运行`);
      assert.equal(answer.set, "");
    }
  });

  await test("selfExe（1.7.2）：规则里写了 true 才有这一项、false / 不写没有、不是布尔就抛错；启动器读到 true 才让垫片如实回答 /proc/self/exe，别的值不运行", () => {
    // 规则文件（guard-rules.cjs）：临时塞探测条目。
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    const rulesApp = join(root, "self-exe-rules-app");
    mkdirSync(rulesApp, { recursive: true });
    const write = () => writeGuardRules({
      env: { ZCODE_P26_APP_DIR: rulesApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
      log: () => {},
    });
    let policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
    for (const entry of CATALOG) {
      if (entry.selfExe === true) assert.equal(policy.tools[entry.name].selfExe, true, `${entry.name} 的 selfExe 该写出来`);
      else assert.equal("selfExe" in policy.tools[entry.name], false, `${entry.name} 没写 selfExe（或是 false），不该凭空写出来`);
    }
    const probe = { name: "selfexeprobe", memoryMb: 1 };
    CATALOG.push(probe);
    try {
      for (const absent of [undefined, false]) {
        if (absent === undefined) delete probe.selfExe; else probe.selfExe = false;
        policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
        assert.equal("selfExe" in policy.tools.selfexeprobe, false, `selfExe=${absent} 不该写出来`);
      }
      probe.selfExe = true;
      policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
      assert.equal(policy.tools.selfexeprobe.selfExe, true);
      for (const wrong of ["true", 1, null, "yes"]) {
        probe.selfExe = wrong;
        assert.throws(write, /selfExe/, `清单里 selfExe=${JSON.stringify(wrong)} 该抛错`);
      }
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
    assert.equal(catalogEntry("selfexeprobe"), undefined, "探测的条目测完要拿掉");

    // 启动器那段 C：规则里的 selfExe 读法。
    const file = join(root, "self-exe.json");
    writeFileSync(file, JSON.stringify({
      cliPolicy: { tools: { off: { memoryMb: 1 }, no: { memoryMb: 1, selfExe: false }, on: { memoryMb: 1, selfExe: true }, bad: { memoryMb: 1, selfExe: "yes" }, n: { memoryMb: 1, selfExe: 1 } } },
    }));
    assert.equal(logic.selfExeField(file, "off"), "0");
    assert.equal(logic.selfExeField(file, "no"), "0");
    assert.equal(logic.selfExeField(file, "on"), "1");
    assert.equal(logic.selfExeField(file, "bad"), "-1", "字符串 true 也不行，只能是布尔");
    assert.equal(logic.selfExeField(file, "n"), "-1");
  });

  await test("passwd（1.7.4）：规则里写了 true 才写、false / 不写没有、不是布尔就抛错；启动器读到 true 才设 ZC_PASSWD=<用户名>:<家>:<shell> 并读回核对，家路径不合规矩不运行", () => {
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    const rulesApp = join(root, "passwd-rules-app");
    mkdirSync(rulesApp, { recursive: true });
    const write = () => writeGuardRules({
      env: { ZCODE_P26_APP_DIR: rulesApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
      log: () => {},
    });
    let policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
    for (const entry of CATALOG) {
      if (entry.passwd === true) assert.equal(policy.tools[entry.name].passwd, true, `${entry.name} 的 passwd 该写出来`);
      else assert.equal("passwd" in policy.tools[entry.name], false, `${entry.name} 没写 passwd（或是 false），不该凭空写出来`);
    }
    assert.equal(policy.tools.ssh.passwd, true, "只有 SSH 打开了 passwd");
    const probe = { name: "passwdprobe", memoryMb: 1 };
    CATALOG.push(probe);
    try {
      for (const absent of [undefined, false]) {
        if (absent === undefined) delete probe.passwd; else probe.passwd = false;
        policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
        assert.equal("passwd" in policy.tools.passwdprobe, false, `passwd=${absent} 不该写出来`);
      }
      probe.passwd = true;
      policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
      assert.equal(policy.tools.passwdprobe.passwd, true);
      for (const wrong of ["true", 1, null, "yes"]) {
        probe.passwd = wrong;
        assert.throws(write, /passwd/, `清单里 passwd=${JSON.stringify(wrong)} 该抛错`);
      }
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
    assert.equal(catalogEntry("passwdprobe"), undefined, "探测的条目测完要拿掉");

    // 启动器那段 C：规则里的 passwd 读法；ZC_PASSWD 的值是「zcode:<家>:/system/bin/sh」，家路径带冒号 / 换行不运行。
    const file = join(root, "passwd.json");
    writeFileSync(file, JSON.stringify({
      cliPolicy: { tools: { off: { memoryMb: 1 }, no: { memoryMb: 1, passwd: false }, on: { memoryMb: 1, passwd: true }, bad: { memoryMb: 1, passwd: "yes" }, n: { memoryMb: 1, passwd: 1 } } },
    }));
    assert.equal(logic.passwdField(file, "off"), "0");
    assert.equal(logic.passwdField(file, "no"), "0");
    assert.equal(logic.passwdField(file, "on"), "1");
    assert.equal(logic.passwdField(file, "bad"), "-1", "字符串 true 也不行，只能是布尔");
    assert.equal(logic.passwdField(file, "n"), "-1");
    assert.deepEqual(logic.passwdEnv("/data/data/pkg/files/cli-home/ssh"), {
      ok: "1",
      value: "zcode:/data/data/pkg/files/cli-home/ssh:/system/bin/sh",
    });
    assert.equal(logic.passwdEnv("/tmp/a:b").ok, "0", "家路径里有冒号不能拼进 ZC_PASSWD");
    assert.equal(logic.passwdEnv("/tmp/a\nb").ok, "0");
    assert.equal(logic.passwdEnv("").ok, "0");
    const launcherSource = readFileSync(join(engineDir, "..", "tools", "native", "ldlaunch.c"), "utf8");
    assert.match(launcherSource, /setenv\("ZC_PASSWD", passwd_expected, 1\)/);
    assert.match(launcherSource, /getenv\("ZC_PASSWD"\)[\s\S]{0,120}strcmp\(checked, passwd_expected\)/, "启动器设完 ZC_PASSWD 要读回核对");
  });

  await test("runtime（1.7.4）：启动器只在规则里写明时才认「程序在别的工具目录里」；坏名字不认；程序归属只认自己的目录、运行时工具的目录、或根本不在工具目录里", () => {
    const tools = "/data/data/pkg/files/cli";
    // 规则文件：真清单生成的（sqlline 借 jdk）+ 几个造的坏取值。
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    // App 目录要先存在（guard-rules.cjs 从解析过的 App 目录往下拼）。
    const runtimeApp = join(root, "runtime-app");
    mkdirSync(runtimeApp, { recursive: true });
    const real = JSON.parse(readFileSync(writeGuardRules({ env: { ZCODE_P26_APP_DIR: runtimeApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir }, log: () => {} }), "utf8"));
    const file = join(root, "runtime-real.json");
    writeFileSync(file, JSON.stringify(real));
    assert.deepEqual(logic.runtimeField(file, "sqlline"), { state: "1", value: "jdk" });
    assert.deepEqual(logic.runtimeField(file, "jdk"), { state: "0", value: "" }, "jdk 不借别人，没有 runtime");
    assert.equal(logic.runtimeField(file, "libtv").state, "0");
    assert.equal(logic.runtimeField(file, "ghost").state, "-2", "规则里没有这个工具");
    // 规则生成器对坏取值直接抛错（tools/test-native-guard.cjs 钉着），所以启动器这边只验「规则文件被手改坏」的情形：
    const bad = join(root, "runtime-bad.json");
    writeFileSync(bad, JSON.stringify({
      cliPolicy: { tools: { slash: { memoryMb: 1, runtime: "a/b" }, dotdot: { memoryMb: 1, runtime: ".." }, dot: { memoryMb: 1, runtime: "." }, num: { memoryMb: 1, runtime: 7 }, empty: { memoryMb: 1, runtime: "" }, arr: { memoryMb: 1, runtime: ["jdk"] } } },
    }));
    for (const tool of ["slash", "dotdot", "dot", "num", "empty", "arr"]) {
      assert.equal(logic.runtimeField(bad, tool).state, "-1", `${tool} 的 runtime 不合规矩，启动器不认`);
    }
    // 程序归属：自己的目录 → 是；运行时工具的目录 → 是；别的工具的目录 → 不是；根本不在工具目录里（工作区里编出来的）→ 是。
    assert.equal(logic.owned(`${tools}/sqlline/lib/x.jar`, tools, "sqlline", "jdk"), 1);
    assert.equal(logic.owned(`${tools}/jdk/bin/java`, tools, "sqlline", "jdk"), 1, "规则写了借 jdk：jdk 目录里的程序算它自己的");
    assert.equal(logic.owned(`${tools}/jdk/bin/java`, tools, "sqlline", undefined), 0, "没写 runtime：别的工具目录里的程序不算");
    assert.equal(logic.owned(`${tools}/python/bin/python3.13`, tools, "sqlline", "jdk"), 0, "借的是 jdk，python 的目录不算");
    assert.equal(logic.owned(`${tools}/jdk/bin/java`, tools, "jdk", undefined), 1, "jdk 自己目录里的程序");
    assert.equal(logic.owned(`${tools}/jdk/bin/java`, tools, "python", undefined), 0);
    assert.equal(logic.owned(`${tools}/jdkx/bin/java`, tools, "sqlline", "jdk"), 0, "jdkx 不是 jdk（按路径段比，不做前缀匹配）");
    assert.equal(logic.owned(`/data/data/pkg/files/home/.zcode/workspace/default/a.out`, tools, "sqlline", "jdk"), 1);
    assert.equal(logic.owned(`${tools}/jdk/bin/java`, `${tools}/`, "sqlline", "jdk"), 1, "工具目录带不带末尾的斜杠都认");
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
    // /data/user/0 与 /data/data 归一成同一个哈希与 project 标记。
    const userWorkspace = "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-1";
    const dataWorkspace = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-1";
    const alias = logic.cache(projects, userWorkspace);
    assert.equal(alias.dir, join(projects, sha(dataWorkspace).slice(0, 16)));
    assert.equal(alias.deps, join(projects, sha(dataWorkspace).slice(0, 16), "py-ext"));
    assert.equal(alias.project, dataWorkspace);
    assert.equal(readFileSync(join(alias.dir, "project"), "utf8"), `${dataWorkspace}\n`);
  });

  await test("启动器（原生）：depsEnv 解析/展开/建目录、xdg/readDeps 规则字段和错误输入", () => {
    logic = nativeLogic();
    const jsonFile = join(root, "deps-env-rules.json");
    writeFileSync(jsonFile, JSON.stringify({
      cliPolicy: { tools: { probe: { memoryMb: 1, deps: "probe-deps", depsEnv: {
        PUB_CACHE: "{deps}",
        MAVEN_OPTS: "-Dmaven.repo.local={deps}/m2/repository",
        TEXMFROOT: "{deps}/tex",
      }, xdgDeps: true, readDeps: ["deps/jdk", "deps/android-sdk"], rssLimitPercent: 25 } } },
    }));
    const parsed = logic.depsEnv(jsonFile, "probe");
    assert.equal(parsed.count, "3");
    assert.deepEqual(parsed.item.sort(), [
      "MAVEN_OPTS=-Dmaven.repo.local={deps}/m2/repository",
      "PUB_CACHE={deps}",
      "TEXMFROOT={deps}/tex",
    ]);
    const project = join(root, "deps-expand-project");
    mkdirSync(project, { recursive: true });
    const expanded = logic.depsExpand("MAVEN_OPTS", "-Dmaven.repo.local={deps}/m2/repository", project);
    assert.equal(expanded.ok, "1");
    assert.equal(expanded.value, `-Dmaven.repo.local=${project}/m2/repository`);
    assert.equal(logic.depsExpand("PUB_CACHE", "{deps}/../x", project).ok, "0");
    assert.equal(logic.depsExpand("PUB_CACHE", "{home}/x", project).ok, "0");
    const cache = join(root, "deps-ensure-cache");
    mkdirSync(cache, { recursive: true });
    const deps = join(cache, "probe-deps");
    assert.equal(logic.depsEnsure(deps, cache, "/packages/http").ok, "1");
    assert.equal(statSync(join(deps, "packages/http")).isDirectory(), true);
    assert.equal(statSync(join(deps, "packages/http")).mode & 0o777, 0o700);
    const xdg = logic.xdgPaths(deps);
    assert.equal(xdg.ok, "1");
    assert.deepEqual([xdg.config, xdg.data, xdg.cache], [join(deps, "config"), join(deps, "data"), join(deps, "cache")]);
    // 目标里的路径段是软链 / 非法时拒绝。
    const outside = join(root, "deps-outside");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(deps, "escape"));
    assert.equal(logic.depsEnsure(deps, cache, "/escape/x").ok, "0");
    assert.equal(logic.depsEnsure(deps, cache, "/../x").ok, "0");
    writeFileSync(jsonFile, JSON.stringify({
      cliPolicy: { tools: { bad: { memoryMb: 1, depsEnv: { PUB_CACHE: "{deps}/../x" } } } },
    }));
    assert.notEqual(logic.depsEnv(jsonFile, "bad").count, "1");
  });

  await test("启动器（原生）：真实 LaTeX 清单的 FONTCONFIG_FILE 是文件型 depsEnv——只建父目录、能生成文件、已有文件通过、已有目录/软链拒绝", () => {
    logic = nativeLogic();
    const latexApp = join(root, "latex-fontconfig-app");
    mkdirSync(latexApp, { recursive: true });
    const rulesFile = writeGuardRules({
      env: { ZCODE_P26_APP_DIR: latexApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
      log: () => {},
    });
    assert.ok(rulesFile, "规则文件该生成出来");
    const latex = JSON.parse(readFileSync(rulesFile, "utf8")).cliPolicy.tools.latex;
    assert.equal(latex.depsEnv.FONTCONFIG_FILE, "{deps}/etc/fonts/fonts.conf");
    const parsed = logic.depsEnv(rulesFile, "latex");
    assert.ok(parsed.item.includes("FONTCONFIG_FILE={deps}/etc/fonts/fonts.conf"), "原生解析要保留真实 LaTeX 清单里的 FONTCONFIG_FILE 模板");
    assert.ok(parsed.item.includes("TEXMFROOT={deps}/share/texlive"));
    const missingFile = logic.depsExpand("FONTCONFIG_FILE", "{deps}", join(root, "x"));
    assert.equal(missingFile.ok, "0", "文件型变量不能指向 {deps} 本身");
    assert.match(missingFile.why, /文件/);
    const cache = join(root, "latex-fontconfig-cache");
    mkdirSync(cache, { recursive: true });
    const deps = join(cache, "latex-texmf");
    const expanded = logic.depsExpand("FONTCONFIG_FILE", latex.depsEnv.FONTCONFIG_FILE, deps);
    assert.equal(expanded.ok, "1", expanded.why);
    const target = join(deps, "etc/fonts/fonts.conf");
    assert.equal(expanded.value, target);
    const suffix = target.slice(deps.length);
    const first = logic.depsEnsureFile(deps, cache, suffix);
    assert.equal(first.ok, "1", first.why);
    assert.equal(statSync(join(deps, "etc/fonts")).isDirectory(), true, "父目录该建出来");
    assert.equal(statSync(join(deps, "etc/fonts")).mode & 0o777, 0o700);
    assert.equal(existsSync(target), false, "最后一段不能预先建成目录或文件");
    // 运行期（LaTeX 的 write_fonts_conf）能据此生成普通文件；已有文件再检查不报错、不改内容。
    writeFileSync(target, "<fontconfig/>");
    const existing = logic.depsEnsureFile(deps, cache, suffix);
    assert.equal(existing.ok, "1", existing.why);
    assert.equal(readFileSync(target, "utf8"), "<fontconfig/>");
    // 同名目录拒绝。
    rmSync(target);
    mkdirSync(target);
    const directory = logic.depsEnsureFile(deps, cache, suffix);
    assert.equal(directory.ok, "0");
    assert.match(directory.why, /不是普通文件/);
    // 同名软链也拒绝。
    rmSync(target, { recursive: true });
    const outside = join(root, "latex-outside.conf");
    writeFileSync(outside, "x");
    symlinkSync(outside, target);
    const linked = logic.depsEnsureFile(deps, cache, suffix);
    assert.equal(linked.ok, "0");
    assert.match(linked.why, /软链/);
    // 原生解析对 FONTCONFIG_FILE: "{deps}" 也要 fail-closed。
    const badFile = join(root, "latex-bad-fontconfig.json");
    writeFileSync(badFile, JSON.stringify({
      cliPolicy: { tools: { bad: { memoryMb: 1, deps: "x", depsEnv: { FONTCONFIG_FILE: "{deps}" } } } },
    }));
    assert.notEqual(logic.depsEnv(badFile, "bad").count, "1");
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

  await test("窄权限方案（原生）：pandoc 独立工具只读写当前工作区与 /dev（无 deps），只读 glibc241 不读 2.31，redirect 前缀只进只读", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, baseRo } = narrowFixture();
    const glibc241Dir = join(engine, "glibc241");
    mkdirSync(glibc241Dir, { recursive: true });
    const pandocDataDir = join(cliRoot, "pandoc", "usr/share/pandoc");
    mkdirSync(pandocDataDir, { recursive: true });
    const zoneinfoDir = join(engine, "zoneinfo");
    mkdirSync(zoneinfoDir, { recursive: true });
    const policy = {
      appDir: dataDir, workspaceRoot: wsRoot, defaultWorkspace: join(wsRoot, "default"), projectsRoot: projects,
      glibcDir: join(engine, "glibc"), glibc241Dir, certsDir: join(engine, "cli-certs"), zoneinfoDir,
      tools: {
        pandoc: { memoryMb: 512, glibc: "241", systemTimezone: true, env: { LC_ALL: "C.UTF-8" }, redirect: { "/usr/share/pandoc": join(cliRoot, "pandoc", "usr/share/pandoc") } },
        python: { memoryMb: 512, deps: "py-ext" },
      },
    };
    const file = join(root, "narrow-pandoc-plan.json");
    writeFileSync(file, JSON.stringify({ cliPolicy: policy }));
    const plan = logic.plan(file, "pandoc", ws, cliRoot, cliHome, baseRo);
    assert.equal(plan.ok, "1", plan.why);
    const wsReal = realpathSync(ws);
    assert.equal(plan.workspace, wsReal);
    assert.equal(plan.deps, "", "pandoc 没有专属依赖子目录，plan.deps 必须为空");
    assert.deepEqual(plan.rw, [wsReal, "/dev"], `pandoc 可写范围只能有当前工作区和 /dev，实际是：${plan.rw.join(", ")}`);
    assert.equal(plan.rw.includes("/usr/share/pandoc"), false, "redirect 前缀不能进可写名单");
    assert.equal(plan.ro.includes("/usr/share/pandoc"), true, "redirect 前缀进只读名单供垫片映射前判定");
    assert.equal(plan.ro.includes(glibc241Dir), true, "glibc 241 运行库目录该只读");
    assert.equal(plan.ro.includes(join(engine, "glibc")), false, "pandoc 用 glibc 241，不该把 2.31 的 glibcDir 放进只读");
    assert.equal(plan.ro.includes(join(cliRoot, "pandoc")), true, "工具自己的程序目录（含数据目录）只读");
    assert.equal(plan.ro.includes(zoneinfoDir), true, "systemTimezone:true 的 pandoc 窄权限只读放行共用 zoneinfo 目录");
    // 别的工具目录、别的项目、依赖目录都既不可读也不可写。
    for (const bad of [join(cliRoot, "python"), join(cliRoot, "latex"), join(wsRoot, "ws-2"), join(projects, "other-bucket"), "/storage/emulated/0/Download"]) {
      for (const list of [plan.rw, plan.ro]) {
        assert.equal(list.some((entry) => entry === bad || entry.startsWith(`${bad}/`)), false, `pandoc 窄权限不该碰到 ${bad}`);
      }
    }
    // 启动器给垫片的 ZC_PATH_REDIRECT 确实把 /usr/share/pandoc 指到工具目录。
    const redir = logic.redirectEnv(file, "pandoc", join(cliRoot, "pandoc"), join(cliHome, "pandoc"));
    assert.equal(redir.state, "1", redir.why);
    assert.equal(redir.env, `/usr/share/pandoc|${pandocDataDir}`);
    assert.equal(redir.set, redir.env);
  });

  await test("cli_run / runTool：pandoc 在 spawn 前的退出码边界——未装/指定 program 127、停用与 .disabled 126（只测启动前拒绝，不实跑 pandoc）", async () => {
    resetAll();
    try {
      const notInstalled = await runTool("pandoc", ["--version"], { appDir, engineDir, nativeDir, env: { ...process.env } });
      assert.equal(notInstalled.code, 127, `未装 pandoc 应回 127，实际 ${notInstalled.code}：${notInstalled.stderr}`);

      installFake("pandoc", { enabled: false });
      const off = await callTool("cli_run", { name: "pandoc", args: ["--version"] }, context());
      assert.match(off.content[0].text, /126/, `停用时 cli_run 应报 126：${off.content[0].text}`);

      installFake("pandoc", { enabled: true });
      setDisabled(appDir, "pandoc", true);
      const markerOff = await runTool("pandoc", ["--version"], { appDir, engineDir, nativeDir, env: { ...process.env } });
      assert.equal(markerOff.code, 126, `.disabled 标记下应回 126，实际 ${markerOff.code}`);

      setDisabled(appDir, "pandoc", false);
      for (const program of ["bin/pandoc", "bin/other"]) {
        const withProgram = await runTool("pandoc", ["--version"], { appDir, engineDir, nativeDir, env: { ...process.env }, program });
        assert.equal(withProgram.code, 127, `只有一个入口的 pandoc 传 program=${program} 必须回 127，实际 ${withProgram.code}`);
        assert.match(withProgram.stderr, /只有一个入口/);
      }
    } finally {
      setDisabled(appDir, "pandoc", false);
      resetAll();
    }
  });

  await test("窄权限方案（原生）：readDeps 只把当前项目桶的 deps/jdk、deps/android-sdk 加入只读，不进 rw；坏路径/别的工作区不放行", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, file, baseRo } = narrowFixture();
    const policy = JSON.parse(readFileSync(file, "utf8")).cliPolicy;
    policy.tools.depsprobe = { memoryMb: 1, readDeps: ["deps/jdk", "deps/android-sdk"] };
    const readFile = join(root, "narrow-read-deps.json");
    writeFileSync(readFile, JSON.stringify({ cliPolicy: policy }));
    const plan = logic.plan(readFile, "depsprobe", ws, cliRoot, cliHome, baseRo);
    assert.equal(plan.ok, "1", plan.why);
    const bucket = join(projects, sha(ws).slice(0, 16));
    assert.ok(plan.ro.includes(join(bucket, "deps/jdk")), "当前项目 deps/jdk 该在 ro 里");
    assert.ok(plan.ro.includes(join(bucket, "deps/android-sdk")), "当前项目 deps/android-sdk 该在 ro 里");
    assert.equal(plan.rw.includes(join(bucket, "deps/jdk")), false);
    assert.equal(plan.rw.includes(join(bucket, "deps/android-sdk")), false);
    // 换一个工作区：只读路径跟着换到那个项目的桶，不会泄漏前一个项目。
    const plan2 = logic.plan(readFile, "depsprobe", join(wsRoot, "ws-2"), cliRoot, cliHome, baseRo);
    assert.equal(plan2.ok, "1", plan2.why);
    const bucket2 = join(projects, sha(join(wsRoot, "ws-2")).slice(0, 16));
    assert.ok(plan2.ro.includes(join(bucket2, "deps/jdk")));
    assert.equal(plan2.ro.includes(join(bucket, "deps/jdk")), false);
    // 不在白名单里的相对目录 / 越出项目桶：规则不运行。
    policy.tools.depsprobe = { memoryMb: 1, readDeps: ["deps/secret"] };
    writeFileSync(readFile, JSON.stringify({ cliPolicy: policy }));
    const bad = logic.plan(readFile, "depsprobe", ws, cliRoot, cliHome, baseRo);
    assert.equal(bad.ok, "0");
    assert.match(bad.why, /readDeps/);
    policy.tools.depsprobe = { memoryMb: 1, readDeps: ["deps/jdk", "../other"] };
    writeFileSync(readFile, JSON.stringify({ cliPolicy: policy }));
    assert.equal(logic.plan(readFile, "depsprobe", ws, cliRoot, cliHome, baseRo).ok, "0");
    // 只读目录不能落在可写依赖目录下面（depsSubdir 叫 deps 会覆盖 readDeps）。
    policy.tools.depsprobe = { memoryMb: 1, deps: "deps", readDeps: ["deps/jdk"] };
    writeFileSync(readFile, JSON.stringify({ cliPolicy: policy }));
    const overlap = logic.plan(readFile, "depsprobe", ws, cliRoot, cliHome, baseRo);
    assert.equal(overlap.ok, "0");
    assert.match(overlap.why, /readDeps/);
  });

  await test("窄权限方案（原生）：readAppDirs 只把 App 的 files/build-tools 只读放给声明它的工具；android.jar 软链的真实目标可读，别的工具不给", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, file: fixtureFile, baseRo } = narrowFixture();
    const policy = JSON.parse(readFileSync(fixtureFile, "utf8")).cliPolicy;
    const jarDir = join(dataDir, "files", "build-tools", "35.0.0", "jars");
    mkdirSync(jarDir, { recursive: true });
    const realJar = join(jarDir, "android.jar");
    writeFileSync(realJar, "android-jar");
    const bucket = join(projects, sha(ws).slice(0, 16));
    const sdkJar = join(bucket, "deps", "android-sdk", "platforms", "android-35", "android.jar");
    mkdirSync(join(sdkJar, ".."), { recursive: true });
    symlinkSync(realJar, sdkJar);
    assert.equal(realpathSync(sdkJar), realJar, "骨架里的 android.jar 是软链，真文件在 files/build-tools 下");
    policy.tools.depsprobe = {
      memoryMb: 1,
      readDeps: ["deps/android-sdk"],
      readAppDirs: ["files/build-tools"],
    };
    policy.tools.plainprobe = { memoryMb: 1, readDeps: ["deps/android-sdk"] };
    const readFile = join(root, "narrow-read-app-dirs.json");
    writeFileSync(readFile, JSON.stringify({ cliPolicy: policy }));
    const plan = logic.plan(readFile, "depsprobe", ws, cliRoot, cliHome, baseRo);
    assert.equal(plan.ok, "1", plan.why);
    const appBuildTools = join(dataDir, "files/build-tools");
    assert.ok(plan.ro.includes(appBuildTools), "声明了 readAppDirs 的工具该只读拿到 App 的 files/build-tools");
    assert.equal(plan.rw.includes(appBuildTools), false, "readAppDirs 不能进可写名单");
    assert.ok(
      plan.ro.some((root) => realJar === root || realJar.startsWith(`${root}/`)),
      `android.jar 的真实目标 ${realJar} 该落在只读名单里`,
    );
    // 没声明 readAppDirs 的工具：即使有同一个项目的 SDK 只读权限，也不能顺着软链读 build-tools 的真文件。
    const plain = logic.plan(readFile, "plainprobe", ws, cliRoot, cliHome, baseRo);
    assert.equal(plain.ok, "1", plain.why);
    assert.equal(plain.ro.includes(appBuildTools), false);
    assert.equal(plain.rw.includes(appBuildTools), false);
    assert.equal(
      plain.ro.some((root) => realJar === root || realJar.startsWith(`${root}/`)),
      false,
      "没声明 readAppDirs 的工具不该读到 build-tools 的真文件",
    );
    // 非白名单、空数组、重复项都不运行。
    for (const bad of [["files/engine"], [], ["files/build-tools", "files/build-tools"], "files/build-tools"]) {
      policy.tools.depsprobe = { memoryMb: 1, readAppDirs: bad };
      writeFileSync(readFile, JSON.stringify({ cliPolicy: policy }));
      const rejected = logic.plan(readFile, "depsprobe", ws, cliRoot, cliHome, baseRo);
      assert.equal(rejected.ok, "0", `readAppDirs=${JSON.stringify(bad)} 该被拒`);
      assert.match(rejected.why, /readAppDirs/);
    }
  });

  await test("窄权限方案（原生）：写了 redirect 的工具把每个系统路径前缀加进只读名单 ro（排在现有只读项后面）、不进 rw；没写的没有；坏前缀不运行", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, baseRo } = narrowFixture();
    const tools = {
      plain: { memoryMb: 1 },
      redirected: { memoryMb: 1, redirect: { "/usr/share/zoneinfo": "/x/zoneinfo", "/opt/zone": "/x/zone" } },
    };
    const policy = {
      appDir: dataDir, workspaceRoot: wsRoot, defaultWorkspace: join(wsRoot, "default"), projectsRoot: projects,
      glibcDir: join(engine, "glibc"), certsDir: join(engine, "cli-certs"), tools,
    };
    const file = join(root, "narrow-redirect.json");
    writeFileSync(file, JSON.stringify({ cliPolicy: policy }));
    // 没写 redirect 的工具：只读名单和以前一样，没有重定向前缀。
    const plain = logic.plan(file, "plain", ws, cliRoot, cliHome, baseRo);
    assert.equal(plain.ok, "1", plain.why);
    assert.equal(plain.ro.includes("/usr/share/zoneinfo"), false);
    assert.equal(plain.ro.includes("/opt/zone"), false);
    assert.equal(plain.rw.includes("/usr/share/zoneinfo"), false);
    // 写了 redirect 的工具：前缀排在现有只读项后面；只读、不在可写名单里（写照旧拒）。
    const redirected = logic.plan(file, "redirected", ws, cliRoot, cliHome, baseRo);
    assert.equal(redirected.ok, "1", redirected.why);
    assert.deepEqual(redirected.ro.slice(-2), ["/usr/share/zoneinfo", "/opt/zone"], `redirect 前缀该排在只读名单最后：${redirected.ro.join(", ")}`);
    assert.equal(redirected.ro.includes("/usr/share/zoneinfo"), true);
    assert.equal(redirected.ro.includes("/opt/zone"), true);
    assert.equal(redirected.rw.includes("/usr/share/zoneinfo"), false, "redirect 前缀只进只读名单，不进可写名单");
    assert.equal(redirected.rw.includes("/opt/zone"), false, "redirect 前缀只进只读名单，不进可写名单");
    // 规则里的 redirect 前缀不合法（以 / 结尾）：不运行。
    const badPolicy = { ...policy, tools: { ...tools, bad: { memoryMb: 1, redirect: { "/opt/": "/x/zone" } } } };
    const badFile = join(root, "narrow-redirect-bad.json");
    writeFileSync(badFile, JSON.stringify({ cliPolicy: badPolicy }));
    const bad = logic.plan(badFile, "bad", ws, cliRoot, cliHome, baseRo);
    assert.equal(bad.ok, "0");
    assert.match(bad.why, /redirect/);
  });

  await test("窄权限方案（原生）：声明了 systemTimezone 的工具只读名单里多一项共用的时区库目录（只读）；没声明或 false 的照旧；规则里缺 zoneinfoDir 不运行", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, baseRo } = narrowFixture();
    const tools = { plain: { memoryMb: 1 }, tz: { memoryMb: 1, systemTimezone: true }, off: { memoryMb: 1, systemTimezone: false } };
    const zoneinfo = join(engine, "zoneinfo");
    const policy = {
      appDir: dataDir, workspaceRoot: wsRoot, defaultWorkspace: join(wsRoot, "default"), projectsRoot: projects,
      glibcDir: join(engine, "glibc"), certsDir: join(engine, "cli-certs"), zoneinfoDir: zoneinfo, tools,
    };
    const file = join(root, "narrow-timezone.json");
    writeFileSync(file, JSON.stringify({ cliPolicy: policy }));
    // 没声明、或者写了 false：只读名单和以前一模一样。
    const plain = logic.plan(file, "plain", ws, cliRoot, cliHome, baseRo);
    assert.equal(plain.ok, "1", plain.why);
    assert.equal(plain.ro.includes(zoneinfo), false);
    const off = logic.plan(file, "off", ws, cliRoot, cliHome, baseRo);
    assert.equal(off.ok, "1", off.why);
    // 只读名单第一项是各自的程序目录（名字不同），比其余的。
    assert.deepEqual(off.ro.slice(1), plain.ro.slice(1));
    // 声明了：时区库目录排在只读名单最后；只读，不在可写名单里。
    const tz = logic.plan(file, "tz", ws, cliRoot, cliHome, baseRo);
    assert.equal(tz.ok, "1", tz.why);
    assert.equal(tz.ro[tz.ro.length - 1], zoneinfo, `时区库目录该排在只读名单最后：${tz.ro.join(", ")}`);
    assert.equal(tz.rw.includes(zoneinfo), false, "时区库只读");
    // 规则里没有 zoneinfoDir（引擎没带时区库）：声明了也不运行。
    const missing = { ...policy };
    delete missing.zoneinfoDir;
    const missingFile = join(root, "narrow-timezone-missing.json");
    writeFileSync(missingFile, JSON.stringify({ cliPolicy: missing }));
    const bad = logic.plan(missingFile, "tz", ws, cliRoot, cliHome, baseRo);
    assert.equal(bad.ok, "0");
    assert.match(bad.why, /zoneinfoDir/);
  });

  await test("系统时区（1.7.2）：规则里写了 true 才有这一项、zoneinfoDir 只在有用的时候写，不是布尔就抛错；启动器只认规矩的时区名、时区库里有这个时区才设，读不到系统时区或库里没有就不设", () => {
    // 规则文件（guard-rules.cjs）：临时塞探测条目。
    const { writeGuardRules } = createRequire(import.meta.url)("../engine/guard-rules.cjs");
    const rulesApp = join(root, "timezone-rules-app");
    mkdirSync(rulesApp, { recursive: true });
    const write = () => writeGuardRules({
      env: { ZCODE_P26_APP_DIR: rulesApp, ZCODE_P26_FILE_SCOPE: "downloads", HOME: home, TMPDIR: join(root, "tmp"), ZCODE_ENGINE_DIR: engineDir },
      log: () => {},
    });
    let policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
    const catalogUsesTimezone = CATALOG.some((entry) => entry.systemTimezone === true);
    for (const entry of CATALOG) {
      if (entry.systemTimezone === true) assert.equal(policy.tools[entry.name].systemTimezone, true, `${entry.name} 的 systemTimezone 该写出来`);
      else assert.equal("systemTimezone" in policy.tools[entry.name], false, `${entry.name} 没写 systemTimezone（或是 false），不该凭空写出来`);
    }
    assert.equal("zoneinfoDir" in policy, catalogUsesTimezone, "zoneinfoDir 只在清单里有工具声明了 systemTimezone 时才写");
    const probe = { name: "timezoneprobe", memoryMb: 1 };
    CATALOG.push(probe);
    try {
      probe.systemTimezone = false;
      policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
      assert.equal("systemTimezone" in policy.tools.timezoneprobe, false);
      probe.systemTimezone = true;
      policy = JSON.parse(readFileSync(write(), "utf8")).cliPolicy;
      assert.equal(policy.tools.timezoneprobe.systemTimezone, true);
      assert.equal(policy.zoneinfoDir, join(realpathSync(engineDir), "zoneinfo"));
      for (const wrong of ["true", 1, null, "yes"]) {
        probe.systemTimezone = wrong;
        assert.throws(write, /systemTimezone/, `清单里 systemTimezone=${JSON.stringify(wrong)} 该抛错`);
      }
    } finally {
      const at = CATALOG.indexOf(probe);
      if (at >= 0) CATALOG.splice(at, 1);
    }
    assert.equal(catalogEntry("timezoneprobe"), undefined, "探测的条目测完要拿掉");

    // 启动器那段 C：时区名的规矩、什么时候设。
    for (const [name, ok] of [
      ["Asia/Shanghai", "1"], ["Etc/GMT+8", "1"], ["US/Pacific", "1"], ["UTC", "1"], ["America/Argentina/Buenos_Aires", "1"],
      ["", "0"], ["/Asia/Shanghai", "0"], ["Asia//Shanghai", "0"], ["../etc/passwd", "0"], ["Asia/../../x", "0"], ["Asia/./x", "0"],
      ["Asia/Shanghai/", "0"], ["A".repeat(64), "0"], ["Asia/Shang hai", "0"], ["Asia/Sha;ng", "0"], ["Asia/Sha|ng", "0"],
    ]) {
      assert.equal(logic.timezoneName(name), ok, `时区名 ${JSON.stringify(name)} 该${ok === "1" ? "" : "不"}被接受`);
    }
    // macOS 的临时目录在 /var → /private/var 的链接后面：时区库目录要用真实路径（真机上启动器核过也是真实路径）。
    const zoneDir = join(realpathSync(root), "zoneinfo-tree");
    mkdirSync(join(zoneDir, "Asia"), { recursive: true });
    writeFileSync(join(zoneDir, "Asia", "Shanghai"), Buffer.concat([Buffer.from("TZif"), Buffer.alloc(40)]));
    assert.deepEqual(logic.timezoneEnv("-", zoneDir), { state: "0", zone: "", why: "" }, "读不到系统时区：什么都不设");
    assert.deepEqual(logic.timezoneEnv("Asia/Shanghai", zoneDir), { state: "1", zone: "Asia/Shanghai", why: "" }, "库里有这个时区：设");
    assert.deepEqual(logic.timezoneEnv("Mars/Olympus", zoneDir), { state: "0", zone: "", why: "" }, "库里没有这个时区：什么都不设");
    assert.deepEqual(logic.timezoneEnv("Asia/Shanghai", join(realpathSync(root), "no-such-zoneinfo")), { state: "0", zone: "", why: "" }, "没带时区库：什么都不设");
    assert.equal(logic.timezoneEnv("../x", zoneDir).state, "-1", "时区名不合规矩：不运行");
    assert.equal(logic.timezoneEnv("Asia/Shanghai", join(root, "zoneinfo-tree")).state, "1", "目录经软链解析后仍能用");
  });

  await test("窄权限方案（原生）：写了 glibc 的工具只读它那一套的目录、没有 glibcDir（2.31 那个）；没写的照旧只有 glibcDir；规则里缺 glibc<编号>Dir 或编号不认识都不运行", () => {
    const { dataDir, wsRoot, projects, engine, cliRoot, cliHome, ws, baseRo } = narrowFixture();
    const setDirs = {};
    const tools = { legacy: { memoryMb: 1 } };
    for (const id of GLIBC_SET_IDS) {
      setDirs[id] = join(engine, `glibc${id}`);
      mkdirSync(setDirs[id], { recursive: true });
      tools[`set-${id}`] = { memoryMb: 1, glibc: id };
    }
    const policy = {
      appDir: dataDir, workspaceRoot: wsRoot, defaultWorkspace: join(wsRoot, "default"), projectsRoot: projects,
      glibcDir: join(engine, "glibc"), certsDir: join(engine, "cli-certs"), tools,
    };
    for (const id of GLIBC_SET_IDS) policy[`glibc${id}Dir`] = setDirs[id];
    const file = join(root, "narrow-sets.json");
    writeFileSync(file, JSON.stringify({ cliPolicy: policy }));
    const legacy = logic.plan(file, "legacy", ws, cliRoot, cliHome, baseRo);
    assert.equal(legacy.ok, "1", legacy.why);
    assert.ok(legacy.ro.includes(join(engine, "glibc")), "没写 glibc 的工具只读名单里该有 glibcDir");
    for (const id of GLIBC_SET_IDS) {
      assert.equal(legacy.ro.includes(setDirs[id]), false, `没写 glibc 的工具不该有 glibc${id} 只读目录`);
      const plan = logic.plan(file, `set-${id}`, ws, cliRoot, cliHome, baseRo);
      assert.equal(plan.ok, "1", `${id}：${plan.why}`);
      assert.ok(plan.ro.includes(setDirs[id]), `${id} 的只读名单里该有 glibc${id}`);
      assert.equal(plan.ro.includes(join(engine, "glibc")), false, `${id} 的只读名单里不该有 2.31 那个 glibcDir`);
      for (const other of GLIBC_SET_IDS) {
        if (other !== id) assert.equal(plan.ro.includes(setDirs[other]), false, `${id} 的只读名单里不该有 glibc${other}`);
      }
      // 规则里没有这一套的 glibc<编号>Dir：不运行（宁可不起，不能用错）。
      const brokenPolicy = { ...policy, tools: { ...tools } };
      delete brokenPolicy[`glibc${id}Dir`];
      const brokenFile = join(root, `narrow-sets-no-${id}.json`);
      writeFileSync(brokenFile, JSON.stringify({ cliPolicy: brokenPolicy }));
      const bad = logic.plan(brokenFile, `set-${id}`, ws, cliRoot, cliHome, baseRo);
      assert.equal(bad.ok, "0", `缺 glibc${id}Dir 该失败`);
      assert.match(bad.why, /glibc/);
    }
    // 不认识的 glibc 编号：不运行。
    const unknownPolicy = { ...policy, tools: { ...tools, ghost: { memoryMb: 1, glibc: "999" } } };
    const unknownFile = join(root, "narrow-sets-unknown.json");
    writeFileSync(unknownFile, JSON.stringify({ cliPolicy: unknownPolicy }));
    const unknown = logic.plan(unknownFile, "ghost", ws, cliRoot, cliHome, baseRo);
    assert.equal(unknown.ok, "0");
    assert.match(unknown.why, /glibc/);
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
    installFake("jdk");
    assert.deepEqual(settingsSetMode("python", "heavy", context()), { ok: true, name: "python", mode: "heavy" });
    assert.equal(readRegistry(appDir).python.mode, "heavy");
    assert.equal(installedTools(appDir).find((tool) => tool.name === "python").mode, "heavy");
    assert.match(statusLine(appDir), /Python（外置）：已启用（当前档位：大活优先/);
    assert.deepEqual(settingsSetMode("jdk", "heavy", context()), { ok: true, name: "jdk", mode: "heavy" });
    // jdk 的档位说明跟着 MODE_RULES 一起出现在状态行里（模型每次都能看到分工建议）。
    assert.match(statusLine(appDir), /JDK（外置）：已启用（当前档位：大活优先——大工程、需要完整版工具链/);
    assert.match(statusLine(appDir), /日常小编译仍用项目级 JDK 17/);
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
    installFake("jdk");
    installFake("dart");
    const view = settingsView(appDir);
    assert.equal(view.ok, true);
    assert.deepEqual(view.installed.map((tool) => tool.name), ["dart", "jdk", "libtv"]);
    // jdk 是两档的工具：modes 按清单原样给设置页（安卓的 parseModes 两种形状都认）。
    const jdk = view.installed.find((tool) => tool.name === "jdk");
    assert.deepEqual(jdk.modes, ["necessary", "heavy"]);
    assert.equal(jdk.mode, "necessary");
    assert.equal(jdk.hasAuth, false);
    assert.equal(view.installed[2].enabled, true);
    assert.equal(view.installed[2].hasAuth, true);
    assert.equal(view.installed[2].modes, null);
    assert.deepEqual(view.available.map((tool) => tool.name), ["python", "ffmpeg", "curl", "rust", "r", "octave", "php", "imagemagick", "dotnet", "sqlline", "ssh", "ocr", "latex", "pandoc"]);
    assert.equal(view.available.find((tool) => tool.name === "ocr").downloadTimeoutMs, 15 * 60_000);
    assert.equal(view.available.find((tool) => tool.name === "latex").downloadTimeoutMs, 30 * 60_000);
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

  await test("git 走 SSH（1.7.4）：ssh 已装且没被停用时预置 GIT_SSH_COMMAND=<nativeDir>/libzctool.so run ssh 和 GIT_SSH_VARIANT=ssh；没装 / 程序缺失 / 停用 / enabled=false 都不设并清掉；引擎启动登记时也会对齐", () => {
    resetAll();
    const saved = {
      command: process.env.GIT_SSH_COMMAND,
      variant: process.env.GIT_SSH_VARIANT,
      appDir: process.env.ZCODE_P26_APP_DIR,
      nativeDir: process.env.ZCODE_NATIVE_DIR,
    };
    const restore = () => {
      for (const [key, value] of [["GIT_SSH_COMMAND", saved.command], ["GIT_SSH_VARIANT", saved.variant], ["ZCODE_P26_APP_DIR", saved.appDir], ["ZCODE_NATIVE_DIR", saved.nativeDir]]) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
    try {
      delete process.env.GIT_SSH_COMMAND;
      delete process.env.GIT_SSH_VARIANT;
      assert.equal(gitSshCommandFor(appDir, nativeDir), null, "没装时不设");
      assert.equal(syncGitSshEnvironment({ appDir, nativeDir }), null);
      assert.equal(process.env.GIT_SSH_COMMAND, undefined);
      assert.equal(process.env.GIT_SSH_VARIANT, undefined);

      installFake("ssh");
      const expected = `${nativeDir}/libzctool.so run ssh`;
      assert.equal(gitSshCommandFor(appDir, nativeDir), expected);
      assert.equal(syncGitSshEnvironment({ appDir, nativeDir }), expected);
      assert.equal(process.env.GIT_SSH_COMMAND, expected);
      assert.equal(process.env.GIT_SSH_VARIANT, "ssh");

      // 停用标记（设置页开关关掉）：一起清掉。
      setDisabled(appDir, "ssh", true);
      assert.equal(gitSshCommandFor(appDir, nativeDir), null);
      assert.equal(syncGitSshEnvironment({ appDir, nativeDir }), null);
      assert.equal(process.env.GIT_SSH_COMMAND, undefined);
      assert.equal(process.env.GIT_SSH_VARIANT, undefined);
      setDisabled(appDir, "ssh", false);
      assert.equal(syncGitSshEnvironment({ appDir, nativeDir }), expected);

      // 注册表 enabled=false：也不设。
      writeRegistry(appDir, { ...readRegistry(appDir), ssh: { ...readRegistry(appDir).ssh, enabled: false } });
      assert.equal(gitSshCommandFor(appDir, nativeDir), null);
      assert.equal(syncGitSshEnvironment({ appDir, nativeDir }), null);
      assert.equal(process.env.GIT_SSH_COMMAND, undefined);

      // 程序文件不在（坏记录）：不设。
      installFake("ssh");
      rmSync(join(toolDir(appDir, "ssh"), "bin", "ssh"));
      assert.equal(gitSshCommandFor(appDir, nativeDir), null);
      assert.equal(syncGitSshEnvironment({ appDir, nativeDir }), null);

      // 引擎启动登记时用 process.env 里的 App / native 目录对齐一次（main.mjs 起引擎时的路径）。
      resetAll();
      installFake("ssh");
      process.env.ZCODE_P26_APP_DIR = appDir;
      process.env.ZCODE_NATIVE_DIR = nativeDir;
      process.env.GIT_SSH_COMMAND = "stale";
      delete process.env.GIT_SSH_VARIANT;
      const registerHome = join(root, "register-git-ssh-home");
      mkdirSync(join(registerHome, ".zcode", "cli"), { recursive: true });
      registerCliServer({ home: registerHome, nodeBin: "/x", engineDir, log: () => {} });
      assert.equal(process.env.GIT_SSH_COMMAND, expected);
      assert.equal(process.env.GIT_SSH_VARIANT, "ssh");
    } finally {
      restore();
    }
  });

  await test("登记：模型那一侧是 stdio 的 MCP（命令 + 脚本，没有地址和令牌）；免确认只有 cli_list 和 cli_services；管理器端口/令牌进 env；配置读不懂就不动", () => {
    const configHome = join(root, "register-home");
    mkdirSync(join(configHome, ".zcode", "cli"), { recursive: true });
    const file = join(configHome, ".zcode", "cli", "config.json");
    writeFileSync(file, JSON.stringify({ mcp: { servers: { other: { type: "stdio", command: "x" } } }, permission: { allowedTools: ["mcp__zcode_cli__cli_install"] }, token: "keep-me" }));
    const registered = registerCliServer({ home: configHome, nodeBin: "/data/app/libnode.so", engineDir, log: () => {} });
    assert.equal(registered.command, "/data/app/libnode.so");
    assert.deepEqual(registered.args, [join(engineDir, "cli", "agent-server.mjs")]);
    assert.equal("url" in registered, false);
    assert.equal("headers" in registered, false);
    assert.equal("env" in registered, false, "没有管理器信息时不写 env");
    const config = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(config.token, "keep-me");
    assert.deepEqual(config.mcp.servers.other, { type: "stdio", command: "x" });
    assert.deepEqual(config.permission.allowedTools, ["mcp__zcode_cli__cli_list", "mcp__zcode_cli__cli_services"]);
    // 管理器起来了：端口和令牌写进 MCP 服务器配置的 env；cli_serve / cli_stop 仍然不在免确认清单里。
    const withServe = registerCliServer({ home: configHome, nodeBin: "/data/app/libnode.so", engineDir, serve: { port: 4567, token: "serve-token" }, log: () => {} });
    assert.deepEqual(withServe.env, { ZCODE_CLI_SERVE_PORT: "4567", ZCODE_CLI_SERVE_TOKEN: "serve-token" });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).permission.allowedTools, ["mcp__zcode_cli__cli_list", "mcp__zcode_cli__cli_services"]);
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
    for (const name of ["libtv", "python", "ffmpeg", "curl", "rust", "rustc", "cargo", "dart", "ssh", "scp", "sftp", "ssh-keygen", "ssh-keyscan", "ssh-add", "ssh-agent", "zc_cli"]) assert.match(script, new RegExp(`^${name}\\(\\)`, "m"), `少了 ${name} 函数`);
    assert.equal(script.includes("cli_install"), false, "shell 函数里还在提 cli_install");
    // 统一入口（1.7.4）：函数体走 libzctool.so run --program <相对入口> <工具名> 参数…；文件头注释里写进脚本的完整写法也换成它。
    assert.ok(script.includes('"${ZCODE_NATIVE_DIR}/libzctool.so" run --program "$program" "$name" "$@"'), "函数体要走统一入口 libzctool.so");
    assert.ok(script.includes('"$ZCODE_NATIVE_DIR/libzctool.so" run --program <相对工具目录的入口> <名字> 参数…'), "文件头注释里要写入口写法");
    assert.equal(script.includes('ZCODE_CLI_GLIBC="$ZCODE_ENGINE_DIR/glibc"'), false, "脚本里不该再有旧的四样环境写法");
    // 用 bash 跑：清单里带连字符的入口函数名（jdk-javac 这类；设备上的 mksh 认，go-run / go-test 早就在用），
    // macOS 的 /bin/sh 是 POSIX 模式、不认。
    const run = (line) => spawnSync("/bin/bash", ["-c", `. ${JSON.stringify(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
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
    fakeEntry(['echo "command=$1"', 'echo "flag=$2"', 'echo "program=$3"', 'echo "name=$4"', "shift 4", 'echo "argc=$#"', 'for a in "$@"; do echo "arg=$a"; done']);
    const ok = run("python -m pip --version");
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(ok.stdout.split("\n").slice(0, 6), [
      "command=run",
      "flag=--program",
      "program=bin/python3.13",
      "name=python",
      "argc=3",
      "arg=-m",
    ]);
    assert.equal(run("zc_cli libtv status --json").stdout.split("\n")[2], "program=bin/libtv");
    setDisabled(appDir, "libtv", true);
    const disabled = run("libtv --version");
    assert.equal(disabled.status, 126);
    assert.match(disabled.stderr, /被停用/);
  });

  await test("shell 函数：外置 JDK——主入口和 8 个工具都解析成 bin/java，补出的参数和 cli_run 一致；带堆参数就不补 -Xmx；zc_cli 只认主入口", async () => {
    resetAll();
    const shellHome = join(root, "shell-home-jdk");
    installShellFunctions(shellHome);
    const script = readFileSync(join(shellHome, ".zcode", "cli-tools.sh"), "utf8");
    for (const name of ["jdk", "jdk-javac", "jdk-jar", "jdk-javap", "jdk-javadoc", "jdk-jmod", "jdk-jlink", "jdk-keytool", "jdk-jshell"]) {
      assert.match(script, new RegExp(`^${name}\\(\\)`, "m"), `少了 ${name} 函数`);
    }
    installFake("jdk");
    fakeEntry(['echo "program=$3"', "shift 4", 'for a in "$@"; do echo "arg=$a"; done', 'echo "lc_all=$LC_ALL"']);
    // 目标 shell（mksh）对连字符函数名是认的（go-run / go-test 早就在用）；macOS 的 /bin/sh 不认，这里用 bash。
    // 调用者的环境里故意给一个别的语言区域：JVM 工具要被固定成 C.UTF-8，别的工具原样带着。
    const run = (line) => spawnSync("/bin/bash", ["-c", `. ${JSON.stringify(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: nativeDir, LC_ALL: "en_US.UTF-8" },
    });
    const args = (r) => r.stdout.split("\n").filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    const cliRunArgs = async (userArgs, program) => {
      const result = await runTool("jdk", userArgs, { appDir, engineDir, nativeDir, env: { ...process.env }, workspace: { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) }, program });
      return result.stdout.split("\n").filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    };
    const home = homeDir(appDir, "jdk");
    const jvm = jdkLaunchArgs(home, []);
    // 主入口和 8 个工具入口：程序都解析成 bin/java。
    for (const key of ["jdk", ...Object.keys(catalogEntry("jdk").programs)]) {
      const invoked = key === "jdk" ? "jdk --version" : `${key} --version`;
      assert.equal(run(invoked).stdout.split("\n")[0], "program=bin/java", `${key} 应当解析成 bin/java（相对工具目录）`);
    }
    // 两条路补出来的参数一字不差：主入口、jdk-javac。
    assert.deepEqual(args(run("jdk -version")), [...jvm, "-version"], "shell 主入口和 cli_run 的参数不一致");
    assert.deepEqual(args(run("jdk -version")), await cliRunArgs(["-version"], undefined));
    const javac = args(run("jdk-javac Hello.java"));
    assert.deepEqual(javac, [...jvm, ...programEntry(catalogEntry("jdk").programs["jdk-javac"]).prepend, "Hello.java"]);
    assert.deepEqual(javac, await cliRunArgs(["Hello.java"], "jdk-javac"));
    // 用户带了堆参数：shell 这条路同样不补 -Xmx。
    assert.deepEqual(args(run("jdk -Xmx256m Hello")), [...jdkLaunchArgs(home, ["-Xmx256m"]), "-Xmx256m", "Hello"]);
    // 语言区域（2026-12-16 真机实测：命令行这条路漏了它，JDK 处理中文文件名直接抛异常）：JVM 工具固定成 C.UTF-8——
    // 主入口、带前缀的入口、zc_cli 都一样，和 cli_run 那条路对得上；不是 JVM 的工具原样带着调用者给的，不被改。
    const envOf = (line) => run(line).stdout.split("\n").find((line2) => line2.startsWith("lc_all="));
    assert.equal(envOf("jdk -version"), "lc_all=C.UTF-8");
    assert.equal(envOf("jdk-javac -version"), "lc_all=C.UTF-8");
    assert.equal(envOf("zc_cli jdk -version"), "lc_all=C.UTF-8");
    installFake("python");
    assert.equal(envOf("python --version"), "lc_all=en_US.UTF-8", "不是 JVM 的工具不该被改语言区域");
    // 只对那一次调用生效：调用者自己的环境没被改。
    assert.equal(run('jdk -version >/dev/null; echo "after=$LC_ALL"').stdout.trim(), "after=en_US.UTF-8");
    // tmpdir 指到工具的家（ZCODE_P26_APP_DIR 在运行时展开）。
    assert.ok(script.includes(`"-Djava.io.tmpdir=\${ZCODE_P26_APP_DIR}/files/cli-home/$name/${JDK_TMP_SUBDIR}"`), "函数体里要有 tmpdir 的 JVM 参数");
    // zc_cli 只认主程序：jdk 是主入口（照样补 JVM 参数），jdk-javac 不是工具名。
    assert.deepEqual(args(run("zc_cli jdk -version")), [...jvm, "-version"]);
    assert.equal(run("zc_cli jdk-javac --version").status, 127);
  });

  await test("跑 / shell 函数：外置 R——r 是 R 本体（不补任何参数），r-script 解析成同一个程序加 --slave --no-echo -f；两条路拼出来的参数一致；父进程给的 R_HOME 不带进去", async () => {
    resetAll();
    const shellHome = join(root, "shell-home-r");
    installShellFunctions(shellHome);
    const script = readFileSync(join(shellHome, ".zcode", "cli-tools.sh"), "utf8");
    for (const name of ["r", "r-script"]) assert.match(script, new RegExp(`^${name}\\(\\)`, "m"), `少了 ${name} 函数`);
    installFake("r");
    fakeEntry(['echo "program=$3"', "shift 4", 'for a in "$@"; do echo "arg=$a"; done', 'echo "r_home=${R_HOME-unset}"', 'echo "lc_all=${LC_ALL-unset}"']);
    const workspace = { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) };
    const run = (line) => spawnSync("/bin/bash", ["-c", `. ${JSON.stringify(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: nativeDir, R_HOME: "/evil" },
    });
    const cliRun = async (userArgs, program) => {
      const result = await runTool("r", userArgs, { appDir, engineDir, nativeDir, env: { ...process.env, R_HOME: "/evil" }, workspace, program });
      assert.equal(result.code, 0, result.stderr);
      return result.stdout.split("\n");
    };
    const shellLines = (line) => run(line).stdout.split("\n");
    const argsOf = (lines) => lines.filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    const relativeExec = "usr/lib/R/bin/exec/R";
    // 主入口：程序就是包里真正的 R 二进制（相对工具目录的路径交给统一入口），后面全是 R 自己的参数。
    const main = await cliRun(["--slave", "-e", "mean(1:10)"], undefined);
    assert.equal(main[0], `program=${relativeExec}`);
    assert.deepEqual(argsOf(main), ["--slave", "-e", "mean(1:10)"]);
    assert.deepEqual(argsOf(shellLines("r --slave -e 'mean(1:10)'")), argsOf(main), "shell 函数和 cli_run 的参数不一致");
    // r-script：同一个程序，前面补 --slave --no-echo -f（脚本要带参数得自己写 --args）。
    const viaScript = await cliRun(["分析.R", "--args", "数据.csv"], "r-script");
    assert.equal(viaScript[0], `program=${relativeExec}`);
    assert.deepEqual(argsOf(viaScript), [...programEntry(catalogEntry("r").programs["r-script"]).prepend, "分析.R", "--args", "数据.csv"]);
    assert.deepEqual(argsOf(shellLines("r-script 分析.R --args 数据.csv")), argsOf(viaScript));
    // 父进程给的 R_HOME 不在白名单里：cli_run 这条路（toolEnvironment）不带；shell 函数那条路把环境原样交给入口，
    // 入口只继承白名单里的（R_HOME 不在），再由启动器按规则文件设成真的 R_HOME——这里的假入口不筛环境，只验 shell 函数没改它。
    assert.equal(viaScript.find((line) => line.startsWith("r_home=")), "r_home=unset");
    assert.equal(shellLines("r --version").find((line) => line.startsWith("r_home=")), "r_home=/evil");
    // 不是 JVM 工具：这两条路都不设语言区域（LC_ALL 在清单的 env 里，由启动器设）。
    assert.equal(viaScript.find((line) => line.startsWith("lc_all=")), "lc_all=unset");
    // zc_cli 只认主程序：r 可以，r-script 不是工具名。
    assert.deepEqual(argsOf(shellLines("zc_cli r --version")), ["--version"]);
    assert.equal(run("zc_cli r-script x.R").status, 127);
    // 入口名写错是 127，并列出能用的。
    const bad = await runTool("r", ["x.R"], { appDir, engineDir, nativeDir, env: { ...process.env }, workspace, program: "rscript" });
    assert.equal(bad.code, 127);
    assert.match(bad.stderr, /r-script/);
  });

  await test("统一入口（原生）：工具名 / --program 路径的规矩、包名从安装库目录推、继承白名单；环境从零拼（固定项 + ZCODE_PROJECT_DIR 原样 + 禁止项一律不带）", () => {
    ztlogic = zctoolLogic();
    for (const name of ["libtv", "a", "a.b", "a-b_c", "jdk-javac"]) assert.equal(ztlogic.nameOk(name), true, `工具名 ${name} 该认`);
    for (const name of ["", ".", "..", "a/b", "../x", "/x", "-x", "--program", "a/../b"]) assert.equal(ztlogic.nameOk(name), false, `工具名 ${name} 不该认`);
    for (const path of ["bin/libtv", "foo", "a/b/c", "."]) assert.equal(ztlogic.relprogOk(path), true, `--program 路径 ${path} 该认`);
    for (const path of ["", "/bin/x", "../x", "a/../b", "..", "a/..", "a/b/../../c"]) assert.equal(ztlogic.relprogOk(path), false, `--program 路径 ${path} 不该认`);
    const pkg = ztlogic.package("/data/app/~~abc==/com.tangzhuo.zcode-xyz==/lib/arm64/libzctool.so");
    assert.equal(pkg.ok, "1");
    assert.equal(pkg.pkg, "com.tangzhuo.zcode");
    assert.equal(ztlogic.package("/data/local/tmp/libzctool.so").ok, "0");
    assert.equal(ztlogic.package("/data/app/com.tangzhuo.zcode/lib/arm64/other.so").pkg, "com.tangzhuo.zcode");
    const kept = [
      "LANG=C.UTF-8", "TZ=Asia/Shanghai", "TERM=xterm", "SHELL=/bin/bash", "USER=u", "LOGNAME=u", "PWD=/w",
      "LC_ALL=C.UTF-8", "LC_CTYPE=C.UTF-8", "LC_NUMERIC=C",
      "HTTP_PROXY=http://p:1", "HTTPS_PROXY=http://p:1", "NO_PROXY=localhost", "ALL_PROXY=socks://p:1",
      "http_proxy=http://p:1", "https_proxy=http://p:1", "no_proxy=localhost", "all_proxy=socks://p:1",
      "ZC_DNS=223.5.5.5", "ANDROID_ROOT=/system", "ANDROID_DATA=/data",
    ];
    for (const entry of kept) assert.equal(ztlogic.keeps(entry), true, `${entry} 该继承`);
    assert.equal(ztlogic.keeps("ZCODE_PROJECT_DIR=/data/user/0/pkg/files/home/.zcode/workspace/ws-1"), true, "ZCODE_PROJECT_DIR 该继承");
    const dropped = [
      "LD_PRELOAD=/evil.so", "LD_LIBRARY_PATH=/evil", "NODE_OPTIONS=--require /evil.js", "NODE_EXTRA_CA_CERTS=/evil",
      "PYTHONPATH=/evil", "SSL_CERT_FILE=/evil", "HOME=/evil", "TMPDIR=/evil",
      "ZCODE_CLI_GLIBC=/evil", "ZCODE_CLI_TOOLS=/evil", "ZCODE_CLI_HOME=/evil", "ZCODE_GUARD_RULES=/evil",
      "ZCODE_GUARD_MODE=observe", "ZCODE_CLI_TOOL=python", "ZCODE_P26_APP_DIR=/evil", "ZCODE_ENGINE_DIR=/evil",
      "ZCODE_NATIVE_DIR=/evil", "ZCODE_SERVER_AUTH_TOKEN=t", "ZCODE_CLI_ADMIN_TOKEN=t", "ZCODE_P26_FILE_SCOPE=all",
      "PATH=/evil", "FOO=bar", "LC_=x", "NOTHING", "ZC_DNSX=1",
    ];
    for (const entry of dropped) assert.equal(ztlogic.keeps(entry), false, `${entry} 不该继承`);
    const app = "/data/data/com.tangzhuo.zcode";
    const engine = `${app}/files/engine/v1`;
    const native = "/data/app/~~abc==/com.tangzhuo.zcode-xyz==/lib/arm64";
    const project = "/data/user/0/com.tangzhuo.zcode/files/home/.zcode/workspace/ws-1";
    const env = ztlogic.env(app, engine, native, "libtv", [`ZCODE_PROJECT_DIR=${project}`, ...kept, ...dropped]);
    assert.equal(env.ok, "1");
    const map = Object.fromEntries(env.entry.map((line) => { const at = line.indexOf("="); return [line.slice(0, at), line.slice(at + 1)]; }));
    assert.equal(map.PATH, `${app}/files/bin:/system/bin:/system/xbin`);
    assert.equal(map.ZCODE_CLI_GLIBC, `${engine}/glibc`);
    assert.equal(map.ZCODE_CLI_TOOLS, `${app}/files/cli`);
    assert.equal(map.ZCODE_CLI_HOME, `${app}/files/cli-home/libtv`);
    assert.equal(map.ZCODE_GUARD_RULES, `${app}/files/run/guard-rules.json`);
    assert.equal(map.ZCODE_P26_APP_DIR, app);
    assert.equal(map.ZCODE_ENGINE_DIR, engine);
    assert.equal(map.ZCODE_NATIVE_DIR, native);
    assert.equal(map.ZCODE_PROJECT_DIR, project, "ZCODE_PROJECT_DIR 原样传（不改写、不解析）");
    const fixedKeys = new Set(["PATH", "ZCODE_CLI_GLIBC", "ZCODE_CLI_TOOLS", "ZCODE_CLI_HOME", "ZCODE_GUARD_RULES", "ZCODE_P26_APP_DIR", "ZCODE_ENGINE_DIR", "ZCODE_NATIVE_DIR"]);
    for (const key of fixedKeys) assert.equal(env.entry.filter((line) => line.startsWith(`${key}=`)).length, 1, `${key} 该正好一条（按入口自己的规则重算，不沿用调用方的）`);
    for (const entry of kept) {
      const at = entry.indexOf("=");
      assert.equal(map[entry.slice(0, at)], entry.slice(at + 1), `${entry} 该原样带进环境`);
    }
    for (const entry of dropped) {
      const key = entry.split("=")[0];
      if (fixedKeys.has(key)) continue;
      assert.equal(key in map, false, `${entry} 不该出现在环境里`);
    }
    const plain = ztlogic.env(app, engine, native, "libtv", ["LANG=C.UTF-8"]);
    assert.equal(plain.entry.some((line) => line.startsWith("ZCODE_PROJECT_DIR=")), false, "没有 ZCODE_PROJECT_DIR 就不设");
    assert.equal(plain.entry.filter((line) => line.startsWith("ZCODE_CLI_HOME="))[0], `ZCODE_CLI_HOME=${app}/files/cli-home/libtv`, "家按参数里的工具名重算");
  });

  await test("统一入口（原生）：规则文件只认 cliPolicy（appDir 一致、glibcDir 真实路径在 files/engine/ 下、有 libc.so.6、正好是 engineDir/glibc），不扫别的；注册表按名字取 executable、kind 不对 / 入口不对就拒", () => {
    ztlogic ||= zctoolLogic();
    const fx = join(root, "zctool-app");
    mkdirSync(join(fx, "files/engine/v1/glibc"), { recursive: true });
    mkdirSync(join(fx, "files/engine/v2/glibc-not"), { recursive: true });
    mkdirSync(join(fx, "files/engine/v3/glibc"), { recursive: true });
    mkdirSync(join(root, "zctool-outside"), { recursive: true });
    writeFileSync(join(fx, "files/engine/v1/glibc/libc.so.6"), "x");
    writeFileSync(join(fx, "files/engine/v2/glibc-not/libc.so.6"), "x");
    writeFileSync(join(root, "zctool-outside/libc.so.6"), "x");
    const appReal = realpathSync(fx);
    const goodGlibc = join(appReal, "files/engine/v1/glibc");
    const writeJson = (name, value) => { const file = join(root, name); writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value)); return file; };
    const good = ztlogic.rules(writeJson("zctool-rules-good.json", { cliPolicy: { appDir: appReal, glibcDir: goodGlibc, workspaceRoot: "/x", tools: { libtv: { memoryMb: 128 } } }, rw: ["/"] }), appReal);
    assert.equal(good.ok, "1");
    assert.equal(good.glibc, goodGlibc);
    assert.equal(good.engine, join(appReal, "files/engine/v1"));
    // appDir 必须一致
    assert.equal(ztlogic.rules(writeJson("zctool-rules-app.json", { cliPolicy: { appDir: "/data/data/other", glibcDir: goodGlibc } }), appReal).ok, "0");
    // glibcDir 的真实路径必须在 <app>/files/engine/ 下面
    assert.equal(ztlogic.rules(writeJson("zctool-rules-outside.json", { cliPolicy: { appDir: appReal, glibcDir: realpathSync(join(root, "zctool-outside")) } }), appReal).ok, "0");
    assert.equal(ztlogic.rules(writeJson("zctool-rules-root.json", { cliPolicy: { appDir: appReal, glibcDir: join(appReal, "files/engine") } }), appReal).ok, "0");
    // 里面要有 libc.so.6
    assert.equal(ztlogic.rules(writeJson("zctool-rules-nolibc.json", { cliPolicy: { appDir: appReal, glibcDir: join(appReal, "files/engine/v3/glibc") } }), appReal).ok, "0");
    // 必须是 engineDir/glibc（不猜版本、不认别的叶子名）
    assert.equal(ztlogic.rules(writeJson("zctool-rules-leaf.json", { cliPolicy: { appDir: appReal, glibcDir: join(appReal, "files/engine/v2/glibc-not") } }), appReal).ok, "0");
    // 没有 cliPolicy / 空文件
    assert.equal(ztlogic.rules(writeJson("zctool-rules-none.json", { rw: ["/"] }), appReal).ok, "0");
    assert.equal(ztlogic.rules(writeJson("zctool-rules-empty.json", ""), appReal).ok, "0");
    // 注册表
    const registry = writeJson("zctool-registry.json", {
      libtv: { name: "libtv", version: "1.0.0", kind: "glibc", executable: "bin/libtv", sha256: "0".repeat(64), enabled: true },
      rust: { name: "rust", version: "1.0.0", executable: "bin/cargo-shim" },
      legacy: { name: "legacy", version: "1.0.0", kind: "", executable: "bin/legacy" },
      elf: { name: "elf", version: "1.0.0", kind: "elf", executable: "bin/elf" },
      noexe: { name: "noexe", version: "1.0.0", kind: "glibc" },
      escape: { name: "escape", version: "1.0.0", kind: "glibc", executable: "../outside" },
      absolute: { name: "absolute", version: "1.0.0", kind: "glibc", executable: "/bin/sh" },
    });
    assert.deepEqual(ztlogic.registry(registry, "libtv"), { state: "1", exe: "bin/libtv" });
    assert.deepEqual(ztlogic.registry(registry, "rust"), { state: "1", exe: "bin/cargo-shim" });
    assert.deepEqual(ztlogic.registry(registry, "legacy"), { state: "1", exe: "bin/legacy" });
    assert.deepEqual(ztlogic.registry(registry, "elf"), { state: "2", exe: "" });
    assert.deepEqual(ztlogic.registry(registry, "noexe"), { state: "3", exe: "" });
    assert.deepEqual(ztlogic.registry(registry, "escape"), { state: "3", exe: "" });
    assert.deepEqual(ztlogic.registry(registry, "absolute"), { state: "3", exe: "" });
    assert.deepEqual(ztlogic.registry(registry, "missing"), { state: "0", exe: "" });
    assert.deepEqual(ztlogic.registry(writeJson("zctool-registry-bad.json", "{ broken"), "libtv"), { state: "0", exe: "" });
  });

  await test("统一入口 cc（原生）：参数解析只收 C（.c/.i/.o/.a）、拒绝 C++ 后缀和 -l/-Wl,/-B/@文件/-shared 等白名单外选项、-o 缺失或重复、-I 只能是工作区里的相对路径", () => {
    ztlogic ||= zctoolLogic();
    const argRoot = join(root, "zctool-cc-args");
    const argWs = join(argRoot, "workspace");
    const argCwd = join(argWs, "ws-1");
    const argOutside = join(argRoot, "outside");
    mkdirSync(join(argCwd, "sub"), { recursive: true });
    mkdirSync(argOutside, { recursive: true });
    writeFileSync(join(argCwd, "sub", "h.h"), "int h;\n");
    symlinkSync(argOutside, join(argCwd, "escape"));
    const cwd = realpathSync(argCwd);
    const ws = realpathSync(argWs);
    const outside = realpathSync(argOutside);
    const ccArgs = (...args) => ztlogic.ccArgs(cwd, ws, ...args);
    const good = ccArgs("a.c", "-O2", "-g3", "-std=gnu11", "-DFOO=1", "-U", "BAR", "-Isub", "-isystem", "sub", "-idirafter", "sub", "-iquote", "sub", "-include", "sub/h.h", "-x", "c", "-o", "out.so");
    assert.equal(good.code, "0", good.message);
    assert.equal(good.output, "out.so");
    assert.deepEqual(good.token, ["a.c", "-O2", "-g3", "-std=gnu11", "-DFOO=1", "-U", "BAR", "-I", "sub", "-isystem", "sub", "-idirafter", "sub", "-iquote", "sub", "-include", "sub/h.h", "-x", "c"]);
    for (const name of ["a.c", "a.i", "a.o", "a.a"]) {
      const result = ccArgs(name, "b.o", "-o", "lib.so");
      assert.equal(result.code, "0", `${name} 该认：${result.message}`);
      assert.deepEqual(result.token, [name, "b.o"]);
    }
    for (const suffix of [".cpp", ".cc", ".cxx", ".c++", ".C", ".hpp", ".hh", ".hxx", ".mm", ".mpp"]) {
      const result = ccArgs(`x${suffix}`, "-o", "x.so");
      assert.equal(result.code, "2", `${suffix} 该拒`);
      assert.match(result.message, /只支持 C/);
    }
    for (const suffix of [".s", ".S"]) {
      const result = ccArgs(`x${suffix}`, "-o", "x.so");
      assert.equal(result.code, "2", `${suffix} 该拒`);
      assert.match(result.message, /汇编/);
    }
    for (const name of ["x.txt", "x.so", "x", "x.c.h"]) {
      assert.equal(ccArgs(name, "-o", "x.so").code, "2", `${name} 该拒`);
    }
    for (const args of [["x.c", "-lstdc++"], ["x.c", "-lc++"], ["x.c", "-lstdc++fs"], ["x.c", "-x", "c++"]]) {
      const result = ccArgs(...args, "-o", "x.so");
      assert.equal(result.code, "2", `${args.join(" ")} 该拒`);
      assert.match(result.message, /只支持 C/);
    }
    for (const args of [
      ["x.c", "-lm"], ["x.c", "-L."], ["x.c", "-Wl,--as-needed"], ["x.c", "-Xlinker", "--as-needed"],
      ["x.c", "-specs=foo"], ["x.c", "@args"], ["x.c", "-B."], ["x.c", "-shared"], ["x.c", "-static"],
      ["x.c", "-nostdlib"], ["x.c", "-nostdinc"], ["x.c", "-pipe"], ["x.c", "-Wall"], ["x.c", "-fPIC"],
      ["x.c", "-c"], ["x.c", "-x", "assembler"], ["x.c", "-I/abs"], ["x.c", "-I../out"], ["x.c", "-Iescape"],
      ["x.c", "-isystem", "escape"], ["x.c", "-idirafter", "/tmp"], ["x.c", "-iquote", "escape"],
      ["x.c", "-include", "../a.h"], ["x.c", "-include", "/etc/passwd"],
    ]) {
      const result = ccArgs(...args, "-o", "x.so");
      assert.equal(result.code, "2", `${args.join(" ")} 该拒：${result.message}`);
    }
    assert.equal(ccArgs("x.c").code, "2", "缺 -o");
    assert.match(ccArgs("x.c").message, /-o/);
    assert.equal(ccArgs("x.c", "-o", "a.so", "-o", "b.so").code, "2", "重复 -o");
    assert.equal(ccArgs("x.c", "-o").code, "2", "-o 没有值");
    assert.equal(ccArgs("-O2", "-o", "x.so").code, "2", "没有源文件");
    assert.equal(ccArgs().code, "125", "没有参数是用法错");

    // 输出路径：必须是 cwd 下的相对 .so、目录要已经存在、不能出工作区、不能跟随软链。
    const outOk = ztlogic.ccOutput(cwd, ws, "lib.so");
    assert.equal(outOk.code, "0", outOk.message);
    assert.equal(outOk.absolute, join(cwd, "lib.so"));
    const outSub = ztlogic.ccOutput(cwd, ws, "sub/lib.so");
    assert.equal(outSub.code, "0", outSub.message);
    assert.equal(outSub.absolute, join(cwd, "sub", "lib.so"));
    writeFileSync(join(cwd, "existing.so"), "old");
    assert.equal(ztlogic.ccOutput(cwd, ws, "existing.so").code, "0", "已存在的 .so 可以覆盖");
    for (const bad of ["../lib.so", "/tmp/lib.so", "sub/../../lib.so", "lib.so/", ".so", "", "lib.txt", "sub/../lib.so"]) {
      const result = ztlogic.ccOutput(cwd, ws, bad);
      assert.equal(result.code, "2", `输出 ${JSON.stringify(bad)} 该拒：${result.message}`);
    }
    assert.equal(ztlogic.ccOutput(cwd, ws, "nodir/lib.so").code, "2", "不自动建目录");
    mkdirSync(join(cwd, "adir.so"));
    assert.equal(ztlogic.ccOutput(cwd, ws, "adir.so").code, "2", "已存在的非普通文件该拒");
    writeFileSync(join(outside, "target.so"), "x");
    symlinkSync(join(outside, "target.so"), join(cwd, "link.so"));
    assert.equal(ztlogic.ccOutput(cwd, ws, "link.so").code, "126", "输出是软链该拒");
    assert.equal(ztlogic.ccOutput(cwd, ws, "escape/lib.so").code, "126", "软链目录逃出工作区该拒");
    assert.equal(ztlogic.ccOutput(outside, ws, "lib.so").code, "126", "cwd 在工作区外该拒");
    assert.equal(ztlogic.ccOutput(cwd, join(argRoot, "missing-ws"), "lib.so").code, "126", "工作区不存在该拒");
  });

  await test("统一入口 cc（原生）：规则表 / 注册表 / 停用 / unavailable / 头 / GCC 的退出码，配方里每一条参数都在且顺序对（2.31 和 2.41 都按目标的 glibc 选头）", () => {
    ztlogic ||= zctoolLogic();
    const appFs = join(root, "zctool-cc-app");
    mkdirSync(appFs, { recursive: true });
    const app = realpathSync(appFs);
    const files = join(app, "files");
    const engine = join(files, "engine");
    const wsRoot = join(files, "home", ".zcode", "workspace");
    const ws1 = join(wsRoot, "ws-1");
    const buildDir = join(ws1, "build");
    const includeDir = join(ws1, "include");
    const incRoot = join(engine, "glibc-include");
    const inc231 = join(incRoot, "231");
    const inc231m = join(inc231, "aarch64-linux-gnu");
    const inc241 = join(incRoot, "241");
    const inc241m = join(inc241, "aarch64-linux-gnu");
    const rInclude = join(engine, "cli", "r-include");
    const pythonInclude = join(files, "cli", "python", "include", "python3.13");
    const jdkInclude = join(files, "cli", "jdk", "include");
    const jdkLinuxInclude = join(jdkInclude, "linux");
    const dartInclude = join(files, "cli", "dart", "include");
    const gccRoot = join(files, "gcc", "16.2.0");
    const gccLib16 = join(gccRoot, "lib", "gcc", "aarch64-linux-android", "16");
    for (const dir of [
      join(files, "run"), join(files, "bin"), join(files, "cli", ".disabled"), join(files, "cli-home"),
      buildDir, includeDir, inc231m, inc241m, rInclude, pythonInclude, jdkInclude, jdkLinuxInclude, dartInclude,
      join(gccLib16, "include"), join(gccLib16, "include-fixed"),
    ]) mkdirSync(dir, { recursive: true });
    const gccBin = join(files, "bin", "gcc");
    writeFileSync(gccBin, "#!/bin/sh\n");
    chmodSync(gccBin, 0o755);
    writeFileSync(join(gccLib16, "libgcc.a"), "x");
    const markerFile = join(files, "run", "gcc-home");
    writeFileSync(markerFile, `${gccRoot}\n`);
    const registryFile = join(files, "cli", "registry.json");
    const registryText = JSON.stringify({
      libtv: { kind: "glibc", executable: "bin/libtv" },
      python: { kind: "glibc", executable: "bin/python3.13" },
      jdk: { kind: "glibc", executable: "bin/java" },
      r: { kind: "glibc", executable: "usr/lib/R/bin/exec/R" },
      octave: { kind: "glibc", executable: "bin/octave-cli" },
      php: { kind: "glibc", executable: "bin/php" },
      imagemagick: { kind: "glibc", executable: "bin/magick" },
      curl: { kind: "elf", executable: "bin/curl" },
      dart: { kind: "glibc", executable: "bin/dart" },
    });
    writeFileSync(registryFile, registryText);
    const baseRules = () => ({
      cliPolicy: {
        appDir: app,
        workspaceRoot: wsRoot,
        glibcDir: join(engine, "glibc"),
        cc: {
          glibcIncludes: {
            "231": { root: inc231, multiarch: inc231m },
            "241": { root: inc241, multiarch: inc241m },
          },
          targets: {
            libtv: { glibc: "231", headers: [] },
            python: { glibc: "231", headers: [pythonInclude] },
            jdk: { glibc: "231", headers: [jdkInclude, jdkLinuxInclude] },
            r: { glibc: "231", headers: [rInclude] },
            octave: { glibc: "231", headers: [], unavailable: "这个版本没带 Octave 开发包（没有 mkoctfile 和 octave 头）；.oct 是 C++ ABI，只支持 C 的 cc 编不了" },
            php: { glibc: "241", headers: [], unavailable: "这个版本没带 PHP 开发包（没有 php.h / phpize / php-config）；FFI 没开" },
            imagemagick: { glibc: "241", headers: [] },
            curl: { glibc: "231", headers: [] },
            dart: { glibc: "231", headers: [dartInclude] },
            rust: { glibc: "231", headers: [] },
          },
        },
      },
    });
    const rulesFile = join(files, "run", "guard-rules.json");
    const setRules = (value) => writeFileSync(rulesFile, typeof value === "string" ? value : JSON.stringify(value));
    const baseRulesText = JSON.stringify(baseRules());
    setRules(baseRulesText);
    const planFor = (tool, ...args) => ztlogic.ccPlan(app, ws1, tool, ...args);

    // 2.31 的 python：从头到尾核一遍 gcc argv（每一条参数都在，顺序照配方）。
    const good = planFor("python", "x.c", "-Iinclude", "-g", "-DFOO", "-o", "build/libpy.so");
    assert.equal(good.code, "0", good.message);
    assert.equal(good.exec, gccBin);
    const expected = [
      gccBin,
      `-B${files}/bin/`,
      `-B${gccLib16}/`,
      "-nostdinc",
      "-isystem", join(gccLib16, "include"),
      "-isystem", join(gccLib16, "include-fixed"),
      "-isystem", inc231,
      "-isystem", inc231m,
      "-isystem", pythonInclude,
      "-U__ANDROID__", "-U__ANDROID_API__", "-U__ANDROID_MIN_SDK_VERSION__", "-U__BIONIC__",
      "-fno-stack-protector", "-fPIC", "-O2", "-shared", "-nostdlib",
      "x.c", "-I", "include", "-g", "-DFOO",
      join(gccLib16, "libgcc.a"),
      "-o", join(realpathSync(buildDir), "libpy.so"),
    ];
    assert.deepEqual(good.arg, expected, "配方和顺序不对");
    // headers 按顺序作为 -isystem 追加；R 的头在 engine/cli/r-include。
    const jdkPlan = planFor("jdk", "a.c", "-o", "build/jni.so");
    assert.equal(jdkPlan.code, "0", jdkPlan.message);
    const jdkAt = jdkPlan.arg.indexOf(jdkInclude);
    assert.ok(jdkAt > 0 && jdkPlan.arg[jdkAt - 1] === "-isystem" && jdkPlan.arg[jdkAt + 1] === "-isystem" && jdkPlan.arg[jdkAt + 2] === jdkLinuxInclude, "jdk 的两个头目录顺序不对");
    const rPlan = planFor("r", "a.c", "-o", "build/r.so");
    assert.equal(rPlan.code, "0", rPlan.message);
    assert.ok(rPlan.arg.includes(rInclude));
    // glibc 241 的目标选 241 那套头。
    const magickPlan = planFor("imagemagick", "a.c", "-o", "build/magick.so");
    assert.equal(magickPlan.code, "0", magickPlan.message);
    assert.ok(magickPlan.arg.includes(inc241) && magickPlan.arg.includes(inc241m), "imagemagick 该用 241 的头");
    assert.equal(magickPlan.arg.includes(inc231), false);
    // 没有 libgcc.a 时不带它。
    rmSync(join(gccLib16, "libgcc.a"));
    const noLibgcc = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(noLibgcc.code, "0", noLibgcc.message);
    assert.equal(noLibgcc.arg.includes(join(gccLib16, "libgcc.a")), false);
    writeFileSync(join(gccLib16, "libgcc.a"), "x");

    // unavailable：打印中文原因、不调编译器、127。
    for (const [tool, pattern] of [["octave", /Octave/], ["php", /PHP/]]) {
      const result = planFor(tool, "x.c", "-o", "build/x.so");
      assert.equal(result.code, "127", `${tool} 该 127：${result.message}`);
      assert.match(result.message, pattern);
      assert.equal(result.arg, undefined, `${tool} 不该有 gcc 参数`);
      assert.equal(result.exec, undefined);
    }
    // 不在 targets / 名字不合法：127 并列出可用工具名。
    for (const tool of ["nope", "../python", "-x", "."]) {
      const result = planFor(tool, "x.c", "-o", "build/x.so");
      assert.equal(result.code, "127", `${tool} 该 127：${result.message}`);
      assert.match(result.message, /可用/);
      assert.match(result.message, /python/);
      assert.match(result.message, /libtv/);
    }
    // 没装 / 停用 / kind 不是 glibc。
    assert.equal(planFor("rust", "x.c", "-o", "build/x.so").code, "127");
    assert.match(planFor("rust", "x.c", "-o", "build/x.so").message, /没有装/);
    writeFileSync(join(files, "cli", ".disabled", "python"), "");
    const disabled = planFor("python", "x.c", "-o", "build/x.so");
    assert.equal(disabled.code, "126", disabled.message);
    assert.match(disabled.message, /停用/);
    rmSync(join(files, "cli", ".disabled", "python"));
    const wrongKind = planFor("curl", "x.c", "-o", "build/x.so");
    assert.equal(wrongKind.code, "127", wrongKind.message);
    assert.match(wrongKind.message, /glibc/);

    // 缺头：把 multiarch 和 python 头目录拿掉，两个绝对路径都要打出来，并说不自动下载、不自动重装。
    rmSync(inc231m, { recursive: true, force: true });
    rmSync(pythonInclude, { recursive: true, force: true });
    const missingHeaders = planFor("python", "x.c", "-o", "build/x.so");
    assert.equal(missingHeaders.code, "127", missingHeaders.message);
    assert.match(missingHeaders.message, new RegExp(inc231m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(missingHeaders.message, new RegExp(pythonInclude.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(missingHeaders.message, /不自动下载、不自动重装/);
    mkdirSync(inc231m, { recursive: true });
    mkdirSync(pythonInclude, { recursive: true });
    // 缺头套（glibcIncludes 里没有目标那一套）也是 127。
    const noSuite = baseRules();
    delete noSuite.cliPolicy.cc.glibcIncludes["241"];
    setRules(noSuite);
    assert.equal(planFor("imagemagick", "x.c", "-o", "build/x.so").code, "127");
    setRules(baseRulesText);

    // 输出不合法 / 越界走 plan 也一样：2 / 126。
    const outsideDir = join(root, "zctool-cc-outside");
    mkdirSync(outsideDir, { recursive: true });
    assert.equal(planFor("python", "x.c", "-o", "../out.so").code, "2");
    assert.equal(planFor("python", "x.c", "-o", "build/out.txt").code, "2");
    assert.equal(ztlogic.ccPlan(app, realpathSync(outsideDir), "python", "x.c", "-o", "out.so").code, "126");

    // 缺 GCC：可执行文件不在、数据目录不在，都是 127 且说没带 GCC，绝不回落 TinyCC。
    rmSync(gccBin);
    const noGcc = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(noGcc.code, "127", noGcc.message);
    assert.match(noGcc.message, /这个安装包里没带 GCC/);
    writeFileSync(gccBin, "#!/bin/sh\n");
    chmodSync(gccBin, 0o755);
    rmSync(gccLib16, { recursive: true, force: true });
    const noGccRoot = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(noGccRoot.code, "127", noGccRoot.message);
    assert.match(noGccRoot.message, /这个安装包里没带 GCC/);
    mkdirSync(join(gccLib16, "include"), { recursive: true });
    mkdirSync(join(gccLib16, "include-fixed"), { recursive: true });
    writeFileSync(join(gccLib16, "libgcc.a"), "x");
    // gcc-home 没了就扫 files/gcc/*/ 取最新；有 gcc-home 时以它为准。
    const newerRoot = join(files, "gcc", "16.9.0");
    const newerLib16 = join(newerRoot, "lib", "gcc", "aarch64-linux-android", "16");
    mkdirSync(newerLib16, { recursive: true });
    writeFileSync(join(newerLib16, "libgcc.a"), "x");
    rmSync(markerFile);
    const scanned = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(scanned.code, "0", scanned.message);
    assert.ok(scanned.arg.includes(`-B${newerLib16}/`), "该用 files/gcc/*/ 里最新的目录");
    writeFileSync(markerFile, `${gccRoot}\n`);
    const markerWins = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(markerWins.code, "0", markerWins.message);
    assert.ok(markerWins.arg.includes(`-B${gccLib16}/`), "gcc-home 记的该优先");
    // files/gcc/current 优先于 marker / mtime 最新；current 无效时不回落旧 marker。
    const currentLink = join(files, "gcc", "current");
    symlinkSync("16.9.0", currentLink);
    const currentWins = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(currentWins.code, "0", currentWins.message);
    assert.ok(currentWins.arg.includes(`-B${currentLink}/lib/gcc/aarch64-linux-android/16/`), "files/gcc/current 应优先");
    rmSync(currentLink);
    symlinkSync("missing-version", currentLink);
    const brokenCurrent = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(brokenCurrent.code, "127", "current 无效应失败，不回落旧 marker");
    assert.match(brokenCurrent.message, /files\/gcc\/current 稳定视图无效/);
    rmSync(currentLink);
    rmSync(newerRoot, { recursive: true, force: true });

    // 规则缺失 / 缺 cc 表 / 缺 workspaceRoot：127。
    rmSync(rulesFile);
    const noRules = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(noRules.code, "127", noRules.message);
    assert.match(noRules.message, /规则文件/);
    setRules(baseRulesText);
    setRules({ cliPolicy: { appDir: app, workspaceRoot: wsRoot } });
    const noCc = planFor("libtv", "a.c", "-o", "build/libtv.so");
    assert.equal(noCc.code, "127", noCc.message);
    assert.match(noCc.message, /cliPolicy\.cc/);
    setRules({ cliPolicy: { appDir: app, cc: { glibcIncludes: {}, targets: {} } } });
    assert.equal(planFor("libtv", "a.c", "-o", "build/libtv.so").code, "127");
    setRules(baseRulesText);
    // C++ / -l / -Wl, 发生在 plan 里也是 2。
    assert.equal(planFor("libtv", "x.cpp", "-o", "build/x.so").code, "2");
    assert.equal(planFor("libtv", "x.c", "-Wl,--as-needed", "-o", "build/x.so").code, "2");
  });

  await test("统一入口 builtin（原生）：只放行第一批十个、命令名 / 危险变量名 / HOME 与 TMPDIR 目录规则 / 失败关闭、环境从零拼、argv[0] 是命令名", () => {
    ztlogic ||= zctoolLogic();
    for (const name of BUILTIN_COMMANDS) {
      const cmd = ztlogic.builtinCmd(name);
      assert.equal(cmd.regex, "1", `${name} 该符合命令名规矩`);
      assert.equal(cmd.allowed, "1", `${name} 该在白名单里`);
    }
    for (const name of ["", "Git", "a/b", "../git", ".", "..", "-git", "git_", "make --"]) {
      assert.equal(ztlogic.builtinCmd(name).ok, "0", `${name} 不该被接受`);
    }
    for (const name of ["bash", "go", "gofmt", "java", "javac", "cc", "tcc", "ar", "ranlib", "zc-run", "zc", "aapt2", "d8", "apksigner", "gradle", "kotlinc", "pnpm", "sqlite3", "go-run", "go-test"]) {
      assert.equal(ztlogic.builtinCmd(name).allowed, "0", `${name} 不在第一批白名单里`);
    }
    for (const name of ["LD_PRELOAD", "LD_LIBRARY_PATH", "LD_", "GCONV_PATH", "LOCPATH", "NLSPATH", "HOSTALIASES", "GLIBC_TUNABLES", "ZC_DNS", "ZC_", "ZCODE_GUARD_RULES", "ZCODE_GUARD_MODE", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "BASH_ENV", "ENV", "PYTHONPATH", "PYTHON", "PIP_INDEX_URL", "PIP_", "SSL_CERT_FILE", "SSL_CERT_"]) {
      assert.equal(ztlogic.builtinDanger(name), true, `${name} 该是危险变量名`);
    }
    for (const name of ["PATH", "HOME", "TMPDIR", "ZCODE_ENGINE_DIR", "ZCODE_GCC_FLAGS", "GIT_AUTHOR_NAME", "LC_ALL", "LANG"]) {
      assert.equal(ztlogic.builtinDanger(name), false, `${name} 不该是危险变量名`);
    }

    const bRoot = join(root, "zctool-builtin-app");
    mkdirSync(join(bRoot, "files", "bin"), { recursive: true });
    mkdirSync(join(bRoot, "files", "run"), { recursive: true });
    mkdirSync(join(bRoot, "files", "engine", "v1", "glibc"), { recursive: true });
    mkdirSync(join(bRoot, "files", "home"), { recursive: true });
    mkdirSync(join(bRoot, "files", "cli-home"), { recursive: true });
    writeFileSync(join(bRoot, "files", "engine", "v1", "glibc", "libc.so.6"), "libc");
    const app = realpathSync(bRoot);
    const engine = join(app, "files", "engine", "v1");
    const glibcDir = join(engine, "glibc");
    const binDir = join(app, "files", "bin");
    for (const name of BUILTIN_COMMANDS) {
      writeFileSync(join(binDir, name), "#!/bin/sh\n");
      chmodSync(join(binDir, name), 0o755);
    }
    const rulesFile = join(app, "files", "run", "guard-rules.json");
    const realNative = realpathSync(nativeDir);
    const expand = (value) => value
      .replaceAll("{app}", app)
      .replaceAll("{engine}", engine)
      .replaceAll("{native}", realNative)
      .replaceAll("{cache}", join(app, "cache"));
    const envOf = (name) => Object.fromEntries(Object.entries(BUILTIN_ENV[name]).map(([key, value]) => [key, expand(value)]));
    const setRules = (value) => writeFileSync(rulesFile, typeof value === "string" ? value : JSON.stringify(value));
    const rulesFor = (name, env = envOf(name)) => ({ cliPolicy: { appDir: app, glibcDir: glibcDir, builtin: { [name]: { env } } } });
    const caller = {
      LANG: "C.UTF-8", TZ: "Asia/Shanghai", TERM: "xterm", SHELL: "/system/bin/sh", USER: "u", LOGNAME: "u",
      PWD: "/data/data/pkg/files/home/.zcode/workspace/ws",
      LC_ALL: "C.UTF-8", LC_CTYPE: "C.UTF-8",
      HTTP_PROXY: "http://p:1", HTTPS_PROXY: "http://p:1", NO_PROXY: "localhost", ALL_PROXY: "socks://p:1",
      http_proxy: "http://p:1", https_proxy: "http://p:1", no_proxy: "localhost", all_proxy: "socks://p:1",
      ZC_DNS: "223.5.5.5", ANDROID_ROOT: "/system", ANDROID_DATA: "/data",
      ZCODE_PROJECT_DIR: "/data/data/pkg/files/home/.zcode/workspace/ws-1",
      LD_PRELOAD: "/evil.so", LD_LIBRARY_PATH: "/evil", NODE_OPTIONS: "--require /evil.js", NODE_EXTRA_CA_CERTS: "/evil",
      ZCODE_GUARD_MODE: "observe", ZCODE_CLI_HOME: "/evil", ZCODE_CLI_TOOLS: "/evil", ZCODE_SERVER_AUTH_TOKEN: "t",
      ZCODE_CLI_ADMIN_TOKEN: "t", ZCODE_P26_APP_DIR: "/evil", ZCODE_ENGINE_DIR: "/evil", ZCODE_NATIVE_DIR: "/evil",
      PYTHONPATH: "/evil", SSL_CERT_FILE: "/evil", FOO: "bar", PATH: "/evil",
    };
    const plan = (name, args = [], env = caller) => ztlogic.builtinPlan(app, realNative, [name, ...args], env);
    const toMap = (lines) => {
      const map = {};
      for (const line of lines || []) { const at = line.indexOf("="); map[line.slice(0, at)] = line.slice(at + 1); }
      return map;
    };

    // 1. 用法错 125；未知命令 / 不合格名字 126，并说清白名单。
    const noCommand = ztlogic.builtinPlan(app, realNative, [], caller);
    assert.equal(noCommand.code, "125");
    assert.match(noCommand.message, /用法：zc-tool builtin <命令> \[参数…\]/);
    for (const bad of ["bash", "go", "gcc", "Git", "../git", ""]) {
      const result = ztlogic.builtinPlan(app, realNative, [bad], caller);
      assert.equal(result.code, "126", `${JSON.stringify(bad)} 该 126`);
      assert.ok(result.message.includes("不在 builtin 白名单（现在放行的是：make、git、node、jq、rg、tree、patch、zip、xz、7zz）"), `${bad} 的说明不对：${result.message}`);
    }

    // 2. 每个命令的成功路径：目标固定 files/bin/<命令>，argv[0] 是命令名，规则 env 都在，HOME/TMPDIR 建 0700。
    for (const name of BUILTIN_COMMANDS) {
      setRules(rulesFor(name));
      const result = plan(name, ["--flag", "arg"]);
      assert.equal(result.code, "0", `${name} 该能跑：${result.message}`);
      assert.equal(result.exec, join(binDir, name));
      assert.deepEqual(result.arg, [name, "--flag", "arg"]);
      const env = toMap(result.entry);
      assert.equal(env.LD_PRELOAD, `${realNative}/libzcguard.so`);
      assert.equal(env.ZCODE_GUARD_RULES, rulesFile);
      assert.equal(env.ZCODE_P26_APP_DIR, app);
      assert.equal(env.ZCODE_ENGINE_DIR, engine);
      assert.equal(env.ZCODE_NATIVE_DIR, realNative);
      for (const [key, value] of Object.entries(envOf(name))) assert.equal(env[key], value, `${name} 的规则 env ${key} 不对`);
      if (envOf(name).HOME) {
        const info = statSync(envOf(name).HOME);
        assert.ok(info.isDirectory() && (info.mode & 0o777) === 0o700, `${name} 的 HOME 该是 0700 目录`);
        assert.equal(realpathSync(envOf(name).HOME), envOf(name).HOME);
      } else {
        assert.equal("HOME" in env, false, `${name} 不该带 HOME`);
      }
      if (envOf(name).TMPDIR) {
        const info = statSync(envOf(name).TMPDIR);
        assert.ok(info.isDirectory() && (info.mode & 0o777) === 0o700, `${name} 的 TMPDIR 该是 0700 目录`);
      } else {
        assert.equal("TMPDIR" in env, false, `${name} 不该带 TMPDIR`);
      }
    }
    for (const name of ["jq", "rg", "tree"]) assert.equal(existsSync(join(app, "cache", "builtin", name)), false, `${name} 不该建目录`);

    // 3. 环境从零拼：继承白名单原样带；禁止项一个不带；固定项不被覆盖；ZCODE_PROJECT_DIR 只在调用方有值时原样传。
    setRules(rulesFor("make"));
    const make = plan("make", ["-j2"]);
    assert.equal(make.code, "0", make.message);
    const makeEnv = toMap(make.entry);
    for (const key of ["LANG", "TZ", "TERM", "SHELL", "USER", "LOGNAME", "PWD", "LC_ALL", "LC_CTYPE", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy", "ZC_DNS", "ANDROID_ROOT", "ANDROID_DATA"]) {
      assert.equal(makeEnv[key], caller[key], `${key} 该继承`);
    }
    assert.equal(makeEnv.ZCODE_PROJECT_DIR, caller.ZCODE_PROJECT_DIR, "ZCODE_PROJECT_DIR 原样传");
    assert.equal(makeEnv.LD_PRELOAD, `${realNative}/libzcguard.so`, "调用方的 LD_PRELOAD 不能带进来");
    assert.equal(makeEnv.PATH, `${app}/files/bin:/system/bin:/system/xbin`, "PATH 用规则表的，不用调用方的");
    for (const key of ["LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "ZCODE_GUARD_MODE", "ZCODE_CLI_HOME", "ZCODE_CLI_TOOLS", "ZCODE_SERVER_AUTH_TOKEN", "ZCODE_CLI_ADMIN_TOKEN", "PYTHONPATH", "SSL_CERT_FILE", "FOO"]) {
      assert.equal(key in makeEnv, false, `${key} 不该从调用方带进来`);
    }
    assert.equal(make.entry.filter((line) => line.startsWith("LD_PRELOAD=")).length, 1);
    assert.equal(make.entry.filter((line) => line.startsWith("ZCODE_P26_APP_DIR=")).length, 1);
    const noProject = { ...caller };
    delete noProject.ZCODE_PROJECT_DIR;
    assert.equal("ZCODE_PROJECT_DIR" in toMap(plan("make", [], noProject).entry), false, "调用方没有 ZCODE_PROJECT_DIR 就不设");
    assert.equal("ZCODE_PROJECT_DIR" in toMap(plan("make", [], { ...caller, ZCODE_PROJECT_DIR: "" }).entry), false, "ZCODE_PROJECT_DIR 空值不设");

    // 4. 失败关闭：规则缺失 / 目标缺失 127；没有 builtin / 条目 / env / 格式不对 / 危险名 / 超容量 126；不回退默认表。
    rmSync(rulesFile);
    const missingRules = plan("make");
    assert.equal(missingRules.code, "127");
    assert.match(missingRules.message, /规则文件/);
    setRules(rulesFor("make"));
    assert.equal(plan("make").code, "0");
    rmSync(join(binDir, "jq"));
    setRules(rulesFor("jq"));
    assert.equal(plan("jq").code, "127", "目标程序不存在该 127");
    writeFileSync(join(binDir, "jq"), "#!/bin/sh\n");
    chmodSync(join(binDir, "jq"), 0o644);
    assert.equal(plan("jq").code, "127", "目标程序不可执行该 127");
    rmSync(join(binDir, "jq"));
    mkdirSync(join(binDir, "jq"));
    assert.equal(plan("jq").code, "127", "目标是目录该 127");
    rmSync(join(binDir, "jq"), { recursive: true, force: true });
    writeFileSync(join(binDir, "jq"), "#!/bin/sh\n");
    chmodSync(join(binDir, "jq"), 0o755);
    setRules({ cliPolicy: { appDir: app, glibcDir: glibcDir } });
    for (const cmd of BUILTIN_COMMANDS) {
      const result = plan(cmd);
      assert.equal(result.code, "126", `没有 cliPolicy.builtin 时 ${cmd} 该 126`);
      assert.match(result.message, /builtin/);
    }
    setRules({ cliPolicy: { appDir: app, glibcDir: glibcDir, builtin: {} } });
    assert.equal(plan("make").code, "126", "没有这个命令的条目该 126");
    setRules({ cliPolicy: { appDir: app, glibcDir: glibcDir, builtin: { make: {} } } });
    assert.equal(plan("make").code, "126", "没有 env 该 126");
    setRules({ cliPolicy: { appDir: app, glibcDir: glibcDir, builtin: { make: { env: [] } } } });
    assert.equal(plan("make").code, "126", "env 不是对象该 126");
    setRules({ cliPolicy: { appDir: app, glibcDir: glibcDir, builtin: { make: { env: {} } } } });
    assert.equal(plan("make").code, "126", "空 env 该 126");
    setRules({ cliPolicy: { appDir: app, glibcDir: glibcDir, builtin: { make: { env: { PATH: 123 } } } } });
    assert.equal(plan("make").code, "126", "env 的值不是字符串该 126");
    setRules(JSON.stringify(rulesFor("make", { PATH: "x" })).replace('"PATH":"x"', '"PATH":"x" "HOME":"y"'));
    assert.equal(plan("make").code, "126", "env 缺逗号该 126");
    setRules(JSON.stringify(rulesFor("make", { PATH: "x" })).replace('"PATH":"x"', '"PATH":"x","PATH":"y"'));
    assert.equal(plan("make").code, "126", "重复变量名该 126");
    setRules(rulesFor("make", { PATH: "" }));
    assert.equal(plan("make").code, "126", "空值该 126");
    setRules(rulesFor("make", { "BAD-NAME": "x" }));
    assert.equal(plan("make").code, "126", "非法变量名该 126");
    for (const dangerous of ["LD_PRELOAD", "LD_LIBRARY_PATH", "GCONV_PATH", "LOCPATH", "NLSPATH", "HOSTALIASES", "GLIBC_TUNABLES", "ZC_OPEN_REDIRECT", "ZCODE_GUARD_MODE", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "BASH_ENV", "ENV", "PYTHONPATH", "PIP_INDEX_URL", "SSL_CERT_FILE"]) {
      setRules(rulesFor("make", { ...envOf("make"), [dangerous]: "/evil" }));
      const result = plan("make");
      assert.equal(result.code, "126", `${dangerous} 该被硬拒`);
      assert.match(result.message, new RegExp(dangerous.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${dangerous} 的说明里要带名字`);
    }
    setRules(rulesFor("make", Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`B_${index}`, "x"]))));
    assert.equal(plan("make").code, "126", "超过 32 条该 126");
    setRules(rulesFor("make", Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`B_${index}`, "x"]))));
    assert.equal(plan("make").code, "0", "32 条该能装下");
    setRules(rulesFor("make", { ...envOf("make"), BIG: "x".repeat(1024) }));
    assert.equal(plan("make").code, "0", "1024 字节的值该能装下");
    setRules(rulesFor("make", { ...envOf("make"), BIG: "x".repeat(1025) }));
    assert.equal(plan("make").code, "126", "1025 字节的值该 126");
    setRules(rulesFor("make", { ...envOf("make"), X: "a\nb" }));
    assert.equal(plan("make").code, "126", "控制字符该 126");

    // 5. HOME / TMPDIR 规则：只能在 <App>/cache/builtin/<命令>/ 下；逐级建目录 0700；父级不能是链接；files/home、files/cli-home 都拒。
    rmSync(join(app, "cache"), { recursive: true, force: true });
    for (const badHome of [join(app, "files", "home"), join(app, "files", "cli-home"), "/tmp", join(app, "cache", "builtin", "git", "home"), `${app}/cache/builtin/make/../make/home`]) {
      setRules(rulesFor("make", { ...envOf("make"), HOME: badHome }));
      assert.equal(plan("make").code, "126", `HOME=${badHome} 该 126`);
    }
    setRules(rulesFor("make"));
    assert.equal(plan("make").code, "0");
    for (const dir of [join(app, "cache"), join(app, "cache", "builtin"), join(app, "cache", "builtin", "make"), join(app, "cache", "builtin", "make", "home"), join(app, "cache", "builtin", "make", "tmp")]) {
      const info = lstatSync(dir);
      assert.ok(info.isDirectory() && !info.isSymbolicLink(), `${dir} 该是目录`);
      assert.equal(info.mode & 0o777, 0o700, `${dir} 该是 0700`);
    }
    rmSync(join(app, "cache", "builtin", "make", "home"), { recursive: true, force: true });
    mkdirSync(join(app, "elsewhere"), { recursive: true });
    symlinkSync(join(app, "elsewhere"), join(app, "cache", "builtin", "make", "home"));
    assert.equal(plan("make").code, "126", "HOME 是符号链接该 126");
    rmSync(join(app, "cache"), { recursive: true, force: true });
    mkdirSync(join(app, "real-cache"), { recursive: true });
    symlinkSync(join(app, "real-cache"), join(app, "cache"));
    assert.equal(plan("make").code, "126", "父级是符号链接该 126");
    rmSync(join(app, "cache"), { force: true });
    rmSync(join(app, "real-cache"), { recursive: true, force: true });
    rmSync(join(app, "elsewhere"), { recursive: true, force: true });
    mkdirSync(join(app, "cache"), { recursive: true });
    writeFileSync(join(app, "cache", "builtin"), "not a dir");
    assert.equal(plan("make").code, "126", "目录位置是普通文件该 126");
    rmSync(join(app, "cache"), { recursive: true, force: true });
  });

  await test("清单：sqlline（外置）——files 格式的四个 jar（SQLLine + SQLite / MySQL / PostgreSQL 驱动）+ 原生库、借外置 JDK 启动；1.7.5 起 OCR / LaTeX 也借外置 Python", () => {
    const sqlline = catalogEntry("sqlline");
    assert.ok(sqlline, "清单里没有 sqlline");
    assert.equal(sqlline.name, "sqlline");
    assert.equal(sqlline.systemTimezone, true);
    assert.equal(sqlline.displayName, "SQLLine（外置）");
    assert.equal(sqlline.kind, "glibc");
    assert.equal(sqlline.version, "1.12.0");
    assert.equal(sqlline.displayVersion, "1.12.0");
    assert.equal(
      sqlline.description,
      "SQLLine 1.12.0：命令行里的 SQL 控制台（JDBC），自带 SQLite、MySQL、PostgreSQL 三个 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15），能直接打开工作区里的 .sqlite / .db 文件，也能连 MySQL / PostgreSQL，是内置 SQLite 的高阶替代。它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）。下载约 19 MB、装好约 20 MB。",
    );
    assert.equal(sqlline.archive, "files");
    assert.equal(sqlline.packages.length, 4);
    assert.deepEqual(sqlline.packages.map((pkg) => pkg.dest), [
      "lib/sqlline-1.12.0-jar-with-dependencies.jar",
      "lib/sqlite-jdbc-3.55.0.0.jar",
      "lib/mysql-connector-j-8.4.0.jar",
      "lib/postgresql-42.7.15.jar",
    ]);
    for (const pkg of sqlline.packages) {
      assert.ok(typeof pkg.file === "string" && pkg.file.length > 0, "包缺 file");
      assert.equal(pkg.urls.length, 4, `${pkg.file} 要有四个来源`);
      for (const url of pkg.urls) {
        assert.ok(url.startsWith("https://"), `${url} 不是 https`);
        assert.ok(["maven.aliyun.com", "repo.huaweicloud.com", "mirrors.cloud.tencent.com", "repo1.maven.org"].includes(new URL(url).host), `${url} 的主机不对`);
      }
      assert.ok(pkg.bytes > 0 && /^[0-9a-f]{64}$/.test(pkg.sha256), `${pkg.file} 的字节数或校验值不对`);
    }
    assert.equal(sqlline.packages[0].bytes, 3127944);
    assert.equal(sqlline.packages[1].bytes, 12391510);
    assert.equal(sqlline.packages[2].bytes, 2533399);
    assert.equal(sqlline.packages[3].bytes, 1223422);
    assert.deepEqual(sqlline.extract, [
      {
        jar: "lib/sqlite-jdbc-3.55.0.0.jar",
        entry: "org/sqlite/native/Linux/aarch64/libsqlitejdbc.so",
        dest: "lib/native/libsqlitejdbc.so",
        bytes: 1150224,
        sha256: "6b0c1e400353e0c917e2014523b1f1976fcd88cd2b75da91b353710f2588378d",
      },
    ]);
    assert.equal(sqlline.downloadBytes, 19276275);
    assert.equal(sqlline.installedBytes, 20569863);
    assert.equal(sqlline.executable, "lib/sqlline-1.12.0-jar-with-dependencies.jar");
    assert.equal(sqlline.runtime, "jdk");
    assert.equal(sqlline.requires, "jdk");
    assert.deepEqual(sqlline.launch, {
      program: "bin/java",
      jvm: [
        "-Dorg.jline.terminal.jna=false",
        "-Dorg.jline.terminal.jansi=false",
        "-Dorg.jline.terminal.exec=false",
        "-Dorg.jline.terminal.dumb=true",
        "-Dorg.sqlite.lib.path={tool}/lib/native",
      ],
      classpath: "lib/sqlline-1.12.0-jar-with-dependencies.jar:lib/sqlite-jdbc-3.55.0.0.jar:lib/mysql-connector-j-8.4.0.jar:lib/postgresql-42.7.15.jar",
      main: "sqlline.SqlLine",
      defaults: [
        ["maxWidth", "200"],
        ["connectInteractionMode", "notAskCredentials"],
        ["isolation", "TRANSACTION_SERIALIZABLE"],
        ["silent", "true"],
      ],
    });
    assert.equal(sqlline.jvm, true);
    assert.equal(sqlline.heap, "256m");
    assert.equal(sqlline.hasAuth, false);
    assert.equal(sqlline.skill, "cli-sqlline");
    assert.deepEqual(sqlline.modes, ["necessary", "heavy"]);
    assert.equal(sqlline.defaultMode, "necessary");
    assert.equal(sqlline.memoryMb, 256);
    assert.equal(sqlline.rssLimitKb, 1_048_576);
    assert.equal(sqlline.builds, false);
    assert.equal(sqlline.support, "sqlline-support");
    assert.equal(sqlline.license, "BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）");
    assert.equal(sqlline.upstream, "https://github.com/julianhyde/sqlline");
    assert.equal(sqlline.memoryNote, "建议 12 GB 内存及以上的手机使用。");
    const runtimeTools = new Set(["sqlline", "ocr", "latex"]);
    for (const entry of CATALOG) {
      if (!runtimeTools.has(entry.name)) {
        assert.equal(entry.runtime, undefined, `${entry.name} 不该有 runtime`);
        assert.equal(entry.requires, undefined, `${entry.name} 不该有 requires`);
        assert.equal(entry.launch, undefined, `${entry.name} 不该有 launch`);
        assert.notEqual(entry.archive, "files", `${entry.name} 不该是 files 格式`);
      }
      if (entry.name !== "sqlline") {
        assert.equal(entry.heap, undefined, `${entry.name} 不该有 heap`);
        assert.equal(entry.extract, undefined, `${entry.name} 不该有 extract`);
      }
    }
  });

  await test("清单：sqlline 的两档规则（necessary / heavy）", () => {
    assert.equal(
      modeRule("sqlline", "necessary"),
      "平时查 SQLite 用内置 python_run（sqlite3 模块）；要看表结构（!tables / !columns）、换输出格式（csv / json）、跑 .sql 脚本时才用外置 SQLLine",
    );
    assert.equal(
      modeRule("sqlline", "heavy"),
      "成批的 SQL、大库、要反复查时直接用外置 SQLLine；单条简单查询仍可用内置 python_run",
    );
  });

  await test("跑：SQLLine（借外置 JDK）——经统一入口 --program bin/java；参数顺序 JVM 通用 → launch.jvm → -cp → 主类 → 默认参数 → 用户参数；用户给了默认项就不补；-Xmx256m；JDK 没装/停用 126，标记文件不在 127", async () => {
    resetAll();
    installFake("jdk");
    installFake("sqlline");
    fakeEntry(['echo "program=$3"', 'echo "name=$4"', "shift 4", 'for a in "$@"; do echo "arg=$a"; done', 'echo "lc_all=$LC_ALL"']);
    const workspace = { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) };
    const base = { appDir, engineDir, nativeDir, env: { ...process.env }, workspace };
    const run = async (args) => {
      const result = await runTool("sqlline", args, base);
      assert.equal(result.code, 0, result.stderr);
      return result.stdout.split("\n");
    };
    const argsOf = (lines) => lines.filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    const dir = toolDir(appDir, "sqlline");
    const jvm = jdkLaunchArgs(homeDir(appDir, "sqlline"), [], "256m");
    assert.equal(jvm[jvm.length - 1], "-Xmx256m");
    const prefix = [
      ...jvm,
      "-Dorg.jline.terminal.jna=false",
      "-Dorg.jline.terminal.jansi=false",
      "-Dorg.jline.terminal.exec=false",
      "-Dorg.jline.terminal.dumb=true",
      `-Dorg.sqlite.lib.path=${dir}/lib/native`,
      "-cp",
      `${dir}/lib/sqlline-1.12.0-jar-with-dependencies.jar:${dir}/lib/sqlite-jdbc-3.55.0.0.jar:${dir}/lib/mysql-connector-j-8.4.0.jar:${dir}/lib/postgresql-42.7.15.jar`,
      "sqlline.SqlLine",
      "--maxWidth=200",
      "--connectInteractionMode=notAskCredentials",
      "--isolation=TRANSACTION_SERIALIZABLE",
      "--silent=true",
    ];
    const plain = await run(["-d", "org.sqlite.JDBC", "-e", "select 1;"]);
    assert.equal(plain[0], "program=bin/java");
    assert.equal(plain[1], "name=sqlline");
    assert.equal(plain.find((line) => line.startsWith("lc_all=")), "lc_all=C.UTF-8");
    assert.deepEqual(argsOf(plain), [...prefix, "-d", "org.sqlite.JDBC", "-e", "select 1;"]);
    // 用户给了 --maxWidth / --outputformat / --silent=false：默认项不重复补，用户的参数原样在后面（用户给了的生效）。
    const custom = ["--maxWidth", "80", "--outputformat=csv", "--silent=false", "-e", "select 1;"];
    const customResult = await run(custom);
    assert.deepEqual(argsOf(customResult), [
      ...jvm,
      "-Dorg.jline.terminal.jna=false",
      "-Dorg.jline.terminal.jansi=false",
      "-Dorg.jline.terminal.exec=false",
      "-Dorg.jline.terminal.dumb=true",
      `-Dorg.sqlite.lib.path=${dir}/lib/native`,
      "-cp",
      `${dir}/lib/sqlline-1.12.0-jar-with-dependencies.jar:${dir}/lib/sqlite-jdbc-3.55.0.0.jar:${dir}/lib/mysql-connector-j-8.4.0.jar:${dir}/lib/postgresql-42.7.15.jar`,
      "sqlline.SqlLine",
      "--connectInteractionMode=notAskCredentials",
      "--isolation=TRANSACTION_SERIALIZABLE",
      ...custom,
    ]);
    const prefixed = await run(["--maxWidth=120", "--silent", "true"]);
    assert.equal(argsOf(prefixed).includes("--maxWidth=200"), false, "用户给了 --maxWidth=… 就不补默认的");
    assert.equal(argsOf(prefixed).includes("--silent=true"), false, "用户给了 --silent 就不补默认的");
    // 用户带堆参数：不补 -Xmx256m。
    const heapGiven = argsOf(await run(["-Xmx128m", "-e", "select 1;"]));
    assert.equal(heapGiven.includes("-Xmx256m"), false);
    assert.ok(heapGiven.includes("-Xmx128m"));
    // JDK 没装：126，说清要先装好并打开 JDK（外置）。
    uninstallFake("jdk");
    const noJdk = await runTool("sqlline", ["-version"], base);
    assert.equal(noJdk.code, 126);
    assert.match(noJdk.stderr, /要先在「设置 → CLI」里装好并打开「JDK（外置）」/);
    // JDK 被停用：同样 126，说清被停用了。
    installFake("jdk");
    setDisabled(appDir, "jdk", true);
    const jdkOff = await runTool("sqlline", ["-version"], base);
    assert.equal(jdkOff.code, 126);
    assert.match(jdkOff.stderr, /要先在「设置 → CLI」里装好并打开「JDK（外置）」/);
    assert.match(jdkOff.stderr, /停用/);
    // 自己目录里的标记文件不在：127。
    rmSync(join(dir, "lib", "sqlline-1.12.0-jar-with-dependencies.jar"));
    const markerGone = await runTool("sqlline", ["-version"], base);
    assert.equal(markerGone.code, 127);
    assert.match(markerGone.stderr, /标记文件不见了/);
  });

  await test("shell 函数：SQLLine（sqlline 和 zc_cli sqlline）——经统一入口 --program bin/java，参数和 cli_run 一致；没装 127、JDK 停用 126；脚本类路径没有 *", async () => {
    resetAll();
    const shellHome = join(root, "shell-home-sqlline");
    installShellFunctions(shellHome);
    const script = readFileSync(join(shellHome, ".zcode", "cli-tools.sh"), "utf8");
    assert.match(script, /^sqlline\(\)/m, "少了 sqlline 函数");
    assert.match(script, /^zc_cli\(\)/m);
    assert.equal(/-cp [^"\n]*\*/.test(script), false, "生成的脚本类路径不能有 *");
    assert.ok(script.includes("lib/sqlline-1.12.0-jar-with-dependencies.jar:${ZCODE_P26_APP_DIR}/files/cli/sqlline/lib/sqlite-jdbc-3.55.0.0.jar:${ZCODE_P26_APP_DIR}/files/cli/sqlline/lib/mysql-connector-j-8.4.0.jar:${ZCODE_P26_APP_DIR}/files/cli/sqlline/lib/postgresql-42.7.15.jar"), "类路径要逐个列出 jar");
    const run = (line) => spawnSync("/bin/bash", ["-c", `. ${JSON.stringify(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ZCODE_P26_APP_DIR: appDir, ZCODE_ENGINE_DIR: engineDir, ZCODE_NATIVE_DIR: nativeDir, LC_ALL: "en_US.UTF-8" },
    });
    // 没装：127。
    const missing = run("sqlline -version");
    assert.equal(missing.status, 127);
    assert.match(missing.stderr, /还没有装/);
    assert.equal(run("zc_cli sqlline -version").status, 127);
    // 装了 JDK 和 sqlline：程序指向 jdk 的 bin/java，两条路的参数和 cli_run 一致。
    installFake("jdk");
    installFake("sqlline");
    fakeEntry(['echo "program=$3"', 'echo "name=$4"', "shift 4", 'for a in "$@"; do echo "arg=$a"; done', 'echo "lc_all=$LC_ALL"']);
    const shellLines = (line) => {
      const result = run(line);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.split("\n");
    };
    const argsOf = (lines) => lines.filter((line) => line.startsWith("arg=")).map((line) => line.slice(4));
    const cliRun = async (userArgs) => {
      const result = await runTool("sqlline", userArgs, {
        appDir, engineDir, nativeDir,
        env: { ...process.env, ZCODE_P26_APP_DIR: appDir },
        workspace: { raw: defaultWorkspace, dir: realpathSync(defaultWorkspace) },
      });
      assert.equal(result.code, 0, result.stderr);
      return result.stdout.split("\n");
    };
    const cliLines = await cliRun(["-d", "org.sqlite.JDBC", "-e", "select 1;"]);
    const shellResult = shellLines("sqlline -d org.sqlite.JDBC -e 'select 1;'");
    const zcResult = shellLines("zc_cli sqlline -d org.sqlite.JDBC -e 'select 1;'");
    assert.equal(shellResult[0], "program=bin/java");
    assert.equal(shellResult[1], "name=sqlline");
    assert.equal(zcResult[0], "program=bin/java");
    assert.equal(zcResult[1], "name=sqlline");
    assert.equal(shellResult.find((line) => line.startsWith("lc_all=")), "lc_all=C.UTF-8");
    assert.deepEqual(shellResult, cliLines, "sqlline 函数和 cli_run 的参数（和程序、LC_ALL）不一致");
    assert.deepEqual(zcResult, cliLines, "zc_cli sqlline 和 cli_run 的参数（和程序、LC_ALL）不一致");
    // 用户给了默认项：两条路都不重复补。
    const customArgs = ["--maxWidth", "80", "--silent=false", "-e", "select 1;"];
    const cliCustom = argsOf(await cliRun(customArgs));
    const shellCustom = argsOf(shellLines("sqlline --maxWidth 80 --silent=false -e 'select 1;'"));
    assert.deepEqual(shellCustom, cliCustom, "用户给了默认项时 shell 和 cli_run 不一致");
    assert.equal(shellCustom.includes("--maxWidth=200"), false);
    assert.equal(shellCustom.includes("--silent=true"), false);
    // JDK 被停用：126，说清原因。
    setDisabled(appDir, "jdk", true);
    const off = run("sqlline -version");
    assert.equal(off.status, 126);
    assert.match(off.stderr, /要先在「设置 → CLI」里装好并打开「JDK（外置）」/);
    assert.match(off.stderr, /停用/);
    const offZc = run("zc_cli sqlline -version");
    assert.equal(offZc.status, 126);
    assert.match(offZc.stderr, /要先在「设置 → CLI」里装好并打开「JDK（外置）」/);
    setDisabled(appDir, "jdk", false);
    uninstallFake("jdk");
    const noJdk = run("sqlline -version");
    assert.equal(noJdk.status, 126);
    assert.match(noJdk.stderr, /要先在「设置 → CLI」里装好并打开「JDK（外置）」/);
  });

  await test("/cli/list 和 listView：sqlline 借 JDK，ocr / latex 借 Python；其它工具没有 requires / runtime", async () => {
    resetAll();
    installFake("jdk");
    const list = await respond(ADMIN, { method: "GET", url: "/cli/list", ...adminHeaders }, context());
    assert.equal(list.status, 200);
    const available = list.body.available.find((tool) => tool.name === "sqlline");
    assert.equal(available.requires, "jdk");
    assert.equal(available.runtime, "jdk");
    for (const tool of list.body.available) {
      if (["sqlline", "ocr", "latex"].includes(tool.name)) continue;
      assert.equal("requires" in tool, false, `${tool.name} 不该有 requires`);
      assert.equal("runtime" in tool, false, `${tool.name} 不该有 runtime`);
    }
    const modelAvailable = listView(appDir).available.find((tool) => tool.name === "sqlline");
    assert.equal(modelAvailable.requires, "jdk");
    assert.equal(modelAvailable.runtime, "jdk");
    for (const name of ["ocr", "latex"]) {
      const item = listView(appDir).available.find((tool) => tool.name === name);
      assert.equal(item.requires, "python");
      assert.equal(item.runtime, "python");
    }
    assert.equal("requires" in listView(appDir).available.find((tool) => tool.name === "python"), false);
    installFake("sqlline");
    const installed = (await respond(ADMIN, { method: "GET", url: "/cli/list", ...adminHeaders }, context())).body.installed;
    const sqlline = installed.find((tool) => tool.name === "sqlline");
    assert.equal(sqlline.requires, "jdk");
    assert.equal(sqlline.runtime, "jdk");
    for (const tool of installed) {
      if (["sqlline", "ocr", "latex"].includes(tool.name)) continue;
      assert.equal("requires" in tool, false, `${tool.name} 不该有 requires`);
      assert.equal("runtime" in tool, false, `${tool.name} 不该有 runtime`);
    }
    const modelInstalled = listView(appDir).installed.find((tool) => tool.name === "sqlline");
    assert.equal(modelInstalled.requires, "jdk");
    assert.equal(modelInstalled.runtime, "jdk");
    // 停用（set-enabled）不拦：sqlline 装着也能把 jdk 关掉（卸载才拦）。
    const off = await respond(ADMIN, { method: "POST", url: "/cli/set-enabled", ...adminHeaders, body: JSON.stringify({ name: "jdk", enabled: false }) }, context());
    assert.deepEqual(off.body, { ok: true, name: "jdk", enabled: false });
    // cli_run 的工具说明里有 SQLLine 那句。
    const runDef = toolDefinitions(appDir).find((tool) => tool.name === "cli_run");
    assert.match(runDef.description, /sqlline -d org\.sqlite\.JDBC -u "jdbc:sqlite:<工作区里的库>" -e "<SQL>;"/);
    assert.match(runDef.description, /JDK（外置）要先装好并打开/);
  });

  await test("统一入口 run（原生）：借运行时工具启动（cliPolicy.tools.<名字>.runtime）——有 runtime 必须给 --program、程序落到运行时工具目录；先核自己的标记文件；坏 runtime / 跨目录 / 没给 --program 是 126、标记文件缺失是 127；没写 runtime 的工具照旧", () => {
    ztlogic ||= zctoolLogic();
    const runRoot = join(root, "zctool-run-app");
    rmSync(runRoot, { recursive: true, force: true });
    mkdirSync(join(runRoot, "files/cli/sqlline/lib"), { recursive: true });
    mkdirSync(join(runRoot, "files/cli/jdk/bin"), { recursive: true });
    mkdirSync(join(runRoot, "files/cli/libtv/bin"), { recursive: true });
    const runApp = realpathSync(runRoot);
    const markerFile = join(runApp, "files/cli/sqlline/lib/sqlline.jar");
    writeFileSync(markerFile, "x");
    writeFileSync(join(runApp, "files/cli/jdk/bin/java"), "x");
    writeFileSync(join(runApp, "files/cli/libtv/bin/libtv"), "x");
    writeFileSync(join(runApp, "files/cli/registry.json"), JSON.stringify({
      sqlline: { name: "sqlline", version: "1.0.0", kind: "glibc", executable: "lib/sqlline.jar" },
      jdk: { name: "jdk", version: "1.0.0", kind: "glibc", executable: "bin/java" },
      libtv: { name: "libtv", version: "1.0.0", kind: "glibc", executable: "bin/libtv" },
    }));
    const writeRules = (name, tools) => { const file = join(root, name); writeFileSync(file, JSON.stringify({ cliPolicy: { tools } })); return file; };
    const withRuntime = writeRules("zctool-run-runtime.json", {
      sqlline: { memoryMb: 256, runtime: "jdk" },
      jdk: { memoryMb: 1024 },
      libtv: { memoryMb: 64 },
    });
    // 有 runtime + --program bin/java：基准目录换成 files/cli/jdk/（不是 sqlline/）。
    const ok = ztlogic.runPlan(runApp, "sqlline", "bin/java", withRuntime);
    assert.equal(ok.code, "0", ok.message);
    assert.equal(ok.program, join(runApp, "files/cli/jdk/bin/java"));
    // 有 runtime 但没给 --program：126，提示写 --program <被借工具里的相对路径>。
    const noProgram = ztlogic.runPlan(runApp, "sqlline", null, withRuntime);
    assert.equal(noProgram.code, "126");
    assert.match(noProgram.message, /这个工具要借另一个工具启动，请写 --program <被借工具里的相对路径>/);
    // 空 --program 也不回落注册表入口，同样 126。
    assert.equal(ztlogic.runPlan(runApp, "sqlline", "", withRuntime).code, "126");
    // 绝对路径 / 带 ..（含跨出被借工具目录）：都拒绝 126。
    for (const bad of ["/bin/java", "../jdk/bin/java", "../../jdk/bin/java", "bin/../../jdk/bin/java"]) {
      const result = ztlogic.runPlan(runApp, "sqlline", bad, withRuntime);
      assert.equal(result.code, "126", `${bad} 该拒`);
      assert.match(result.message, /--program 的路径不对/);
    }
    // runtime 等于自己、不是合法工具名、或者不是字符串：126。
    const badRuntimes = [["self", "sqlline"], ["slash", "jdk/bin"], ["dotdot", ".."], ["dot", "."], ["dash", "-jdk"], ["empty", ""], ["number", 7], ["array", ["jdk"]]];
    for (const [label, runtimeValue] of badRuntimes) {
      const rules = writeRules(`zctool-run-bad-${label}.json`, { sqlline: { memoryMb: 256, runtime: runtimeValue } });
      const result = ztlogic.runPlan(runApp, "sqlline", "bin/java", rules);
      assert.equal(result.code, "126", `${label} 该 126`);
      assert.match(result.message, /runtime 不认识/, `${label} 要说清规则里的 runtime 不认识`);
    }
    // 自己目录里的标记文件（注册表 executable）不在：127，说「没有装」；程序文件还在也一样。
    rmSync(markerFile);
    const noMarker = ztlogic.runPlan(runApp, "sqlline", "bin/java", withRuntime);
    assert.equal(noMarker.code, "127");
    assert.match(noMarker.message, /没有装「sqlline」/);
    assert.match(noMarker.message, /标记文件不见了/);
    writeFileSync(markerFile, "x");
    // 被借工具目录里的程序不存在：127。
    const missingJava = ztlogic.runPlan(runApp, "sqlline", "bin/nope", withRuntime);
    assert.equal(missingJava.code, "127");
    assert.match(missingJava.message, /程序文件不见了/);
    assert.equal(missingJava.program, "");
    // 没写 runtime 的工具：行为和以前一样（自己的目录 + 注册表 executable / --program）。
    const plain = ztlogic.runPlan(runApp, "libtv", null, withRuntime);
    assert.equal(plain.code, "0", plain.message);
    assert.equal(plain.program, join(runApp, "files/cli/libtv/bin/libtv"));
    const plainProgram = ztlogic.runPlan(runApp, "libtv", "bin/libtv", withRuntime);
    assert.equal(plainProgram.code, "0", plainProgram.message);
    assert.equal(plainProgram.program, join(runApp, "files/cli/libtv/bin/libtv"));
    // 别的工具的 runtime 不会串到它身上；规则里没有这个工具的条目也照旧。
    const otherRules = writeRules("zctool-run-other.json", { sqlline: { memoryMb: 256, runtime: "jdk" } });
    const otherTool = ztlogic.runPlan(runApp, "libtv", "bin/libtv", otherRules);
    assert.equal(otherTool.code, "0", otherTool.message);
    assert.equal(otherTool.program, join(runApp, "files/cli/libtv/bin/libtv"));
  });

  await test("规则文件里的 runtimeLaunch（1.7.4）：cliPolicy.runtimeLaunch.sqlline 和 jdkLaunchArgs + runtimeLaunchPrefix + missingDefaults 逐项相同（规则是唯一来源，入口只读它）", () => {
    const rtRoot = join(root, "runtime-launch-pin-app");
    mkdirSync(join(rtRoot, "files", "run"), { recursive: true });
    const pinnedRulesFile = writeGuardRules({
      env: {
        ZCODE_P26_APP_DIR: rtRoot,
        ZCODE_P26_FILE_SCOPE: "downloads",
        HOME: join(rtRoot, "files", "home"),
        TMPDIR: join(root, "tmp"),
        ZCODE_ENGINE_DIR: engineDir,
      },
      log: () => {},
    });
    const policy = JSON.parse(readFileSync(pinnedRulesFile, "utf8")).cliPolicy;
    assert.deepEqual(Object.keys(policy.runtimeLaunch), ["sqlline", "ocr", "latex"], "只有带 launch 的工具写 runtimeLaunch");
    assert.equal("tools" in policy.runtimeLaunch, false, "cliPolicy.runtimeLaunch 里不许有 tools 键");
    assert.equal(JSON.stringify(policy).split('"tools"').length - 1, 1, 'cliPolicy 里只能有一个 "tools" 键');
    const sqlline = catalogEntry("sqlline");
    const realApp = realpathSync(rtRoot);
    const tool = toolDir(realApp, "sqlline");
    const toolHome = homeDir(realApp, "sqlline");
    const rule = policy.runtimeLaunch.sqlline;
    assert.deepEqual(Object.keys(rule), ["jvm", "classpath", "main", "defaults", "locale"]);
    // 规则里的 jvm = jdkLaunchArgs 的通用参数 + launch.jvm（逐项相同）。
    assert.deepEqual(rule.jvm, [...jdkLaunchArgs(toolHome, [], sqlline.heap), ...launchJvmArgs(sqlline, { tool, home: toolHome })]);
    assert.equal(rule.jvm.at(-1), `-Dorg.sqlite.lib.path=${tool}/lib/native`);
    assert.equal(rule.jvm.at(-6), "-Xmx256m");
    assert.equal(rule.classpath, launchClasspath(sqlline, { tool }));
    assert.equal(rule.main, sqlline.launch.main);
    assert.deepEqual(rule.defaults, sqlline.launch.defaults);
    assert.equal(rule.locale, JDK_LOCALE);
    // 整串和 runtimeLaunchArgs（jdkLaunchArgs + runtimeLaunchPrefix + missingDefaults）逐项相同。
    assert.deepEqual(
      [...rule.jvm, "-cp", rule.classpath, rule.main, ...missingDefaults(rule.defaults, [])],
      runtimeLaunchArgs(sqlline, { tool, home: toolHome, userArgs: [] }),
    );
    // 1.7.5：OCR / LaTeX 的 Python 模式复用同一份规则，jvm 栏只装解释器参数；没有 -cp、-D 或 -Xmx。
    for (const name of ["ocr", "latex"]) {
      const entry = catalogEntry(name);
      const pythonTool = toolDir(realApp, name);
      const pythonHome = homeDir(realApp, name);
      const pythonRule = policy.runtimeLaunch[name];
      assert.deepEqual(Object.keys(pythonRule), ["jvm", "classpath", "main", "defaults", "locale"]);
      assert.deepEqual(pythonRule.jvm, entry.launch.args);
      assert.equal(pythonRule.classpath, "");
      assert.equal(pythonRule.main, join(pythonTool, entry.launch.main));
      assert.equal(pythonRule.jvm.some((arg) => arg.startsWith("-D") || arg.startsWith("-Xmx")), false);
      assert.deepEqual(
        [...pythonRule.jvm, pythonRule.main, ...missingDefaults(pythonRule.defaults, [])],
        runtimeLaunchArgs(entry, { tool: pythonTool, home: pythonHome, userArgs: [] }),
      );
    }
  });

  await test("统一入口 run（原生）：runtimeLaunch 短写法补齐顺序（jvm → -cp → 主类 → defaults → 用户参数）、堆参数与已给默认项不重复补、参数里已有主类一个字节都不改、无 runtimeLaunch 工具不变、LC_ALL 补上", () => {
    ztlogic ||= zctoolLogic();
    const fixture = join(root, "runtime-launch-fixture.json");
    const rule = {
      jvm: [
        "-Djava.io.tmpdir=/h/sqlline/tmp",
        "-Djava.awt.headless=true",
        "-Dfile.encoding=UTF-8",
        "-Xmx256m",
        "-Dorg.sqlite.lib.path=/tools/sqlline/lib/native",
      ],
      classpath: "/tools/sqlline/lib/a.jar:/tools/sqlline/lib/b.jar",
      main: "sqlline.SqlLine",
      defaults: [
        ["maxWidth", "200"],
        ["connectInteractionMode", "notAskCredentials"],
        ["isolation", "TRANSACTION_SERIALIZABLE"],
        ["silent", "true"],
      ],
      locale: "C.UTF-8",
    };
    writeFileSync(fixture, JSON.stringify({
      cliPolicy: {
        tools: { sqlline: { memoryMb: 256, runtime: "jdk" }, libtv: { memoryMb: 64 } },
        runtimeLaunch: { sqlline: rule },
      },
    }));
    const basePrefix = [...rule.jvm, "-cp", rule.classpath, rule.main];
    const allDefaults = ["--maxWidth=200", "--connectInteractionMode=notAskCredentials", "--isolation=TRANSACTION_SERIALIZABLE", "--silent=true"];
    // 1) 短写法：补齐 jvm → -cp → 主类 → 全部默认参数 → 用户参数（顺序对）。
    const userArgs = ["-d", "org.sqlite.JDBC", "-e", "select 1;"];
    const short = ztlogic.runtimeArgs(fixture, "sqlline", ...userArgs);
    assert.equal(short.code, "0");
    assert.equal(short.present, "1");
    assert.equal(short.apply, "1");
    assert.equal(short.locale, "C.UTF-8");
    const fullPrefix = [...basePrefix, ...allDefaults];
    assert.deepEqual(short.prefix, fullPrefix);
    assert.deepEqual(short.final, [...fullPrefix, ...userArgs]);
    // 2) 用户给了堆参数（-Xmx / -Xms / -XX:MaxRAM 开头任何一个）：规则里的 -Xmx256m 不补，其余的照补。
    for (const heapArg of ["-Xmx128m", "-Xms64m", "-XX:MaxRAMPercentage=50", "-XX:MaxRAM=2g"]) {
      const result = ztlogic.runtimeArgs(fixture, "sqlline", heapArg, "-e", "select 1;");
      assert.equal(result.apply, "1");
      assert.equal(result.prefix.includes("-Xmx256m"), false, `${heapArg} 时不该补规则里的 -Xmx256m`);
      assert.equal(result.prefix.includes("-Dfile.encoding=UTF-8"), true, `${heapArg} 时其余 jvm 参数照补`);
      assert.deepEqual(result.final, [...result.prefix, heapArg, "-e", "select 1;"]);
    }
    // 没带堆参数：照补 -Xmx256m。
    assert.equal(ztlogic.runtimeArgs(fixture, "sqlline", "-e", "select 1;").prefix.includes("-Xmx256m"), true);
    // 3) defaults：用户给了 --名字 或 --名字=… 就不补那一项，其余默认参数按清单顺序照补。
    const custom = ztlogic.runtimeArgs(fixture, "sqlline", "--maxWidth", "80", "--silent=false", "--isolation=READ_COMMITTED", "-e", "select 1;");
    assert.equal(custom.apply, "1");
    assert.deepEqual(custom.prefix, [...basePrefix, "--connectInteractionMode=notAskCredentials"]);
    const customEq = ztlogic.runtimeArgs(fixture, "sqlline", "--maxWidth=120", "-e", "select 1;");
    assert.equal(customEq.prefix.includes("--maxWidth=200"), false, "--maxWidth=… 不该再补默认值");
    assert.equal(customEq.prefix.includes("--silent=true"), true);
    assert.equal(customEq.prefix.includes("--connectInteractionMode=notAskCredentials"), true);
    assert.equal(customEq.prefix.includes("--isolation=TRANSACTION_SERIALIZABLE"), true);
    assert.deepEqual(customEq.prefix.slice(0, basePrefix.length), basePrefix);
    // 4) 参数里已经有主类（cli_run / shell 函数拼好了）：一个字节都不改。
    const manual = ["-Xmx128m", "-cp", "/x/a.jar", "sqlline.SqlLine", "--silent=true", "-e", "select 1;"];
    const existingMain = ztlogic.runtimeArgs(fixture, "sqlline", ...manual);
    assert.equal(existingMain.code, "0");
    assert.equal(existingMain.present, "1");
    assert.equal(existingMain.apply, "0");
    assert.equal(existingMain.prefix, undefined, "已有主类时不该补任何参数");
    assert.deepEqual(existingMain.final, manual, "已有主类时用户参数原样转发");
    // 5) 规则里没有 runtimeLaunch 的工具：present=0、apply=0、参数原样（行为不变）。
    const plain = ztlogic.runtimeArgs(fixture, "libtv", "--version");
    assert.equal(plain.code, "0");
    assert.equal(plain.present, "0");
    assert.equal(plain.apply, "0");
    assert.equal(plain.prefix, undefined);
    assert.deepEqual(plain.final, ["--version"]);
    const noTable = join(root, "runtime-launch-no-table.json");
    writeFileSync(noTable, JSON.stringify({ cliPolicy: { tools: { sqlline: { memoryMb: 256, runtime: "jdk" } } } }));
    const noLaunch = ztlogic.runtimeArgs(noTable, "sqlline", "-e", "select 1;");
    assert.equal(noLaunch.present, "0");
    assert.equal(noLaunch.apply, "0");
    assert.deepEqual(noLaunch.final, ["-e", "select 1;"]);
    // 6) 规则里的 runtimeLaunch 坏了：失败关闭 126，不运行。
    const broken = join(root, "runtime-launch-broken.json");
    writeFileSync(broken, JSON.stringify({ cliPolicy: { runtimeLaunch: { sqlline: { ...rule, main: "" } } } }));
    const bad = ztlogic.runtimeArgs(broken, "sqlline", "-e", "x");
    assert.equal(bad.code, "126");
    assert.match(bad.message, /runtimeLaunch/);
    // 7) LC_ALL：短写法补 LC_ALL=C.UTF-8（覆盖继承来的值、不重复）；已有主类 / 没有 runtimeLaunch 的工具不动环境。
    const app = "/data/data/pkg";
    const engine = `${app}/files/engine/v1`;
    const native = "/data/app/pkg/lib/arm64";
    const envWith = (lcAll) => {
      const env = { PATH: process.env.PATH, ZCODE_PROJECT_DIR: "/w" };
      if (lcAll !== undefined) env.LC_ALL = lcAll;
      return env;
    };
    const applied = ztlogic.runtimeEnv(envWith("en_US.UTF-8"), app, engine, native, fixture, "sqlline", "-e", "select 1;");
    assert.equal(applied.code, "0");
    assert.equal(applied.ok, "1");
    assert.equal(applied.apply, "1");
    assert.deepEqual(applied.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=C.UTF-8"], "LC_ALL 要被换成 C.UTF-8 且只有一条");
    const appliedNoCaller = ztlogic.runtimeEnv(envWith(), app, engine, native, fixture, "sqlline", "-e", "select 1;");
    assert.deepEqual(appliedNoCaller.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=C.UTF-8"], "调用方没给 LC_ALL 也要补上");
    const existing = ztlogic.runtimeEnv(envWith("en_US.UTF-8"), app, engine, native, fixture, "sqlline", "-Xmx1g", "sqlline.SqlLine", "-e", "x");
    assert.equal(existing.apply, "0");
    assert.deepEqual(existing.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=en_US.UTF-8"], "已有主类时不动环境");
    const noLaunchEnv = ztlogic.runtimeEnv(envWith("en_US.UTF-8"), app, engine, native, fixture, "libtv", "--version");
    assert.equal(noLaunchEnv.apply, "0");
    assert.deepEqual(noLaunchEnv.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=en_US.UTF-8"], "没有 runtimeLaunch 的工具不动环境");
    const noLaunchEnvEmpty = ztlogic.runtimeEnv(envWith(), app, engine, native, fixture, "libtv", "--version");
    assert.equal(noLaunchEnvEmpty.entry.some((line) => line.startsWith("LC_ALL=")), false, "没有 runtimeLaunch 且调用方没给时不该凭空加 LC_ALL");
  });

  console.log(failures.length ? `\n${failures.length} 组没过：\n${failures.map((line) => `  - ${line}`).join("\n")}` : `\nok：${passed} 组全部通过`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
