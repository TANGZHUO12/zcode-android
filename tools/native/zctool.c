// CLI 工具的统一入口（编成安装库目录里的 libzctool.so）。1.7.4。
//
// 干什么：`zc-tool run [--program <相对工具目录的路径>] <工具名> [参数…]`
//
// 模型跑外置工具原来有四条路（shell 函数、cli_run、护栏转交、工具互调），环境各不一样。现在都走这里：
// 入口自己把启动器（libzccli.so）要的四样环境（ZCODE_CLI_GLIBC / ZCODE_CLI_TOOLS / ZCODE_CLI_HOME /
// ZCODE_GUARD_RULES）和最小环境拼好，最后 execv 启动器。**启动器的全部核对照旧**：停用标记、规则条目、
// glibc 套（2.31 / 2.41 由启动器按规则文件里的 cliPolicy.tools.<名字>.glibc 选，入口不管）、45% 内存预算、
// 当前工作区、程序落点、读回 LD_PRELOAD——护栏核心一行不改。
//
// 自己是谁、App 是哪个、路径在哪，全按入口自己的安装位置和规则文件推，**不信任调用方的环境**：
//   1. 真实路径在安装库目录 .../lib/<abi>/libzctool.so（从 files/bin/zc-tool 软链执行时 realpath 后仍落到这里）；
//      包名按 ldlaunch.c 的办法推（去掉最后三段 lib/<abi>/<文件>，取最后一段第一个 - 之前）。
//   2. 启动器就在同一个目录里（libzccli.so），不在就不运行（127）。
//   3. App 目录按包名在 /data/data/<包名>、/data/user/0/<包名>、/data/user/<uid/100000>/<包名> 里找
//      （realpath 后存在的真实目录）；ZCODE_P26_APP_DIR 若正好是其中之一也认。找不到不运行（126）。
//   4. 规则文件 <App>/files/run/guard-rules.json：不存在 / 读不了就 127（和 cli_run 同口径：规则没写出来，等引擎启动完）。
//      只用现成的 JSON 读取函数读 cliPolicy.glibcDir / cliPolicy.appDir：glibcDir 的真实路径必须在
//      <App>/files/engine/ 下面、里面有 libc.so.6、且正好是 engineDir/glibc（engineDir 是它的上一级）；
//      cliPolicy.appDir 必须和第 3 步的 realpath 一致。不满足就 126，**不自己扫 files/engine/ 里的目录猜版本**。
//   5. 工具名：非空、无 /、不是 . 或 ..、不以 - 开头（和 ldlaunch.c 的 plain_name 一致）。
//   6. 程序路径：读 <App>/files/cli/registry.json 找工具名 → executable（相对工具目录）；没装 / 没记录 127；
//      记录的 kind 有值且不是 "glibc" → 127。--program 给的必须相对、不以 / 开头、没有 .. 段（不合格 126），
//      拼成 <App>/files/cli/<工具>/<相对路径> 后 access(R_OK) 粗查（不存在 127）。最终落点仍由启动器 program_place 再核。
//   7. 环境从零拼一份最小环境（不透传调用方全部环境，见 inherit_env 的白名单）：
//      固定：PATH=<App>/files/bin:/system/bin:/system/xbin、ZCODE_CLI_GLIBC=<engineDir>/glibc、
//            ZCODE_CLI_TOOLS=<App>/files/cli、ZCODE_CLI_HOME=<App>/files/cli-home/<目标工具名>（按参数里的工具名重算，
//            绝不沿用调用方的）、ZCODE_GUARD_RULES=<App>/files/run/guard-rules.json、ZCODE_P26_APP_DIR / ZCODE_ENGINE_DIR /
//            ZCODE_NATIVE_DIR。
//      继承：ZCODE_PROJECT_DIR（原样传，不校验不改写；项目依赖哈希会先把 /data/user/0 归一成 /data/data）、LC_*、LANG、TZ、TERM、SHELL、
//            USER、LOGNAME、PWD、代理四项大小写、ZC_DNS、ANDROID_ROOT、ANDROID_DATA、
//            ZCODE_PROTOC / ZCODE_PROTOC_INCLUDE（内置 protoc 的路径；和启动器、run.mjs 同一份口径）。
//      不带：调用方的 ZCODE_CLI_* / ZCODE_P26_* / ZCODE_GUARD_RULES / ZCODE_GUARD_MODE / ZCODE_CLI_TOOL / LD_* /
//            NODE_OPTIONS / NODE_EXTRA_CA_CERTS / PYTHONPATH / SSL_CERT_FILE / 两把令牌 等。
//   8. 转交：execv("<nativeDir>/libzccli.so", ["libzccli.so", "<程序绝对路径>", ...参数], env)。
//      不 fork、不 chdir、不改 stdio、不写任何文件、不建目录；打开的 fd 都用 O_CLOEXEC 并及时关；PID 不变
//      （cli_run 的超时 / 看门狗 / 进程组都还成立）。
//   9. 退出码：用法错 125；认不出 App / 规则里没有可用 cliPolicy.glibcDir / 工具名或 --program 不合法 /
//      启动失败 126；未装 / 程序缺失 / 启动器缺失 127；内存不够 71。错误一行中文 + 路径，成功路径静默。

#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "cli-policy.h"

#ifndef ZC_SOURCE_FP
#define ZC_SOURCE_FP "unknown"
#endif

extern char **environ;

/* 规则文件 / 注册表都很小；读文件的上限和启动器一样（4 MB）。 */
#define ZC_FILE_LIMIT (4 * 1024 * 1024)

/** 这个进程真正在执行的程序是哪个文件（内核记的 /proc/self/exe）。 */
static int own_path(char *out, size_t capacity) {
    if (!out || capacity < 2) return 0;
    ssize_t length = readlink("/proc/self/exe", out, capacity - 1);
    if (length <= 0 || (size_t)length >= capacity - 1) return 0;
    out[length] = 0;
    return 1;
}

/** [path] 的上一级目录（去掉末尾多余的斜杠再按最后一个斜杠切开）；是光秃秃的根或者放不下就返回 0。 */
static int parent_dir(const char *path, char *out, size_t capacity) {
    if (!path || !path[0] || !out || capacity == 0) return 0;
    char copy[PATH_MAX];
    if (snprintf(copy, sizeof copy, "%s", path) >= (int)sizeof copy) return 0;
    size_t length = strlen(copy);
    while (length > 1 && copy[length - 1] == '/') copy[--length] = 0;
    char *slash = strrchr(copy, '/');
    if (!slash) return 0;
    if (slash == copy) {
        if (capacity < 2) return 0;
        out[0] = '/';
        out[1] = 0;
        return 1;
    }
    *slash = 0;
    size_t parent_length = strlen(copy);
    if (parent_length + 1 > capacity) return 0;
    memcpy(out, copy, parent_length + 1);
    return 1;
}

/** 包名：从入口自己的安装位置推，和 ldlaunch.c 的 app_package 一个办法。 */
static int app_package_from_self(const char *self, char *out, size_t capacity) {
    if (!self || strncmp(self, "/data/app/", 10) != 0) return 0;
    char copy[PATH_MAX];
    if (snprintf(copy, sizeof copy, "%s", self) >= (int)sizeof copy) return 0;
    for (int i = 0; i < 3; i++) {
        char *slash = strrchr(copy, '/');
        if (!slash || slash == copy) return 0;
        *slash = 0;
    }
    const char *last = strrchr(copy, '/');
    if (!last || !last[1]) return 0;
    last++;
    size_t length = strcspn(last, "-");
    if (length == 0 || length >= capacity) return 0;
    memcpy(out, last, length);
    out[length] = 0;
    return 1;
}

/** 工具名的规矩：不空、不带斜杠、不是 . 或 ..、不以 - 开头（ldlaunch.c 的 plain_name 再加一条减号）。 */
static int plain_tool_name(const char *name) {
    return name && name[0] && name[0] != '-' && !strchr(name, '/') && strcmp(name, ".") != 0 && strcmp(name, "..") != 0;
}

/** 路径里有没有正好是 `..` 的一段（按 / 切段）。 */
static int has_dotdot_segment(const char *path) {
    if (!path) return 0;
    const char *segment = path;
    for (const char *cursor = path;; cursor++) {
        if (*cursor != '/' && *cursor != 0) continue;
        size_t length = (size_t)(cursor - segment);
        if (length == 2 && segment[0] == '.' && segment[1] == '.') return 1;
        if (*cursor == 0) return 0;
        segment = cursor + 1;
    }
}

/** --program / 注册表里的入口：相对路径、不以 / 开头、不能有 `..` 段。 */
static int relative_program_ok(const char *path) {
    return path && path[0] && path[0] != '/' && !has_dotdot_segment(path);
}

/** 读文件时有没有碰上内存不够（调用方据此区分 127 和 71）。 */
static int read_out_of_memory = 0;

/** 把整个普通文件读进内存（打开时带 O_CLOEXEC，读完就关）。读不到返回 NULL；空文件返回一个空串。 */
static char *read_whole_file(const char *path) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    struct stat info;
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_size < 0 || info.st_size > ZC_FILE_LIMIT) {
        close(fd);
        return NULL;
    }
    size_t size = (size_t)info.st_size;
    char *text = malloc(size + 1);
    if (!text) {
        read_out_of_memory = 1;
        close(fd);
        return NULL;
    }
    size_t got = 0;
    while (got < size) {
        ssize_t count = read(fd, text + got, size - got);
        if (count < 0) {
            if (errno == EINTR) continue;
            free(text);
            close(fd);
            return NULL;
        }
        if (count == 0) break;
        got += (size_t)count;
    }
    close(fd);
    text[got] = 0;
    return text;
}

/** 拼 a + b + c（c 可以是 NULL）；内存不够返回 NULL。 */
static char *join_parts(const char *a, const char *b, const char *c) {
    const char *first = a ? a : "";
    const char *second = b ? b : "";
    const char *third = c ? c : "";
    size_t first_length = strlen(first), second_length = strlen(second), third_length = strlen(third);
    char *out = malloc(first_length + second_length + third_length + 1);
    if (!out) return NULL;
    memcpy(out, first, first_length);
    memcpy(out + first_length, second, second_length);
    memcpy(out + first_length + second_length, third, third_length);
    out[first_length + second_length + third_length] = 0;
    return out;
}

/** 调用方能带进来的环境变量（只认名字，值原样留着）：见文件头第 7 条。 */
static int inherit_env(const char *entry) {
    if (!entry) return 0;
    const char *equal = strchr(entry, '=');
    if (!equal || equal == entry) return 0;
    size_t length = (size_t)(equal - entry);
    static const char *const kept[] = {
        "ZCODE_PROJECT_DIR", "LANG", "TZ", "TERM", "SHELL", "USER", "LOGNAME", "PWD",
        "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
        "http_proxy", "https_proxy", "no_proxy", "all_proxy",
        "ZC_DNS", "ANDROID_ROOT", "ANDROID_DATA",
        // 内置 protoc 的两个路径变量（指向我们自己的受保护目录）：和启动器的 keep_for_tool、run.mjs 的
        // INHERITED_ENV 同一份口径，工具脚本里能拿到标准库目录。通用变量 PROTOC 不放行（那等于让模型把
        // 构建指向任意程序）；外置 Rust 的 prost-build 按 PATH 找 files/bin 里的 protoc。
        "ZCODE_PROTOC", "ZCODE_PROTOC_INCLUDE",
    };
    for (size_t i = 0; i < sizeof kept / sizeof kept[0]; i++) {
        if (strlen(kept[i]) == length && strncmp(entry, kept[i], length) == 0) return 1;
    }
    // LC_* 这一族（至少要有一个字符在 LC_ 后面；"LC_=" 不算）。
    return length > 3 && strncmp(entry, "LC_", 3) == 0;
}

typedef struct {
    char **items;      // 每条都是 "名字=值"，末尾 NULL
    size_t count;
    size_t capacity;
} env_list;

/** 放掉一份环境表（里面的字符串和表一起放）。 */
static void env_list_free(env_list *list) {
    if (!list) return;
    for (size_t i = 0; i < list->count; i++) free(list->items[i]);
    free(list->items);
    list->items = NULL;
    list->count = 0;
    list->capacity = 0;
}

/** 把 [entry] 的前 [length] 个字节复制一份挂到表尾。 */
static int env_list_push(env_list *list, const char *entry, size_t length) {
    if (list->count + 2 > list->capacity) {
        size_t capacity = list->capacity ? list->capacity * 2 : 16;
        while (capacity < list->count + 2) capacity *= 2;
        char **grown = realloc(list->items, capacity * sizeof(char *));
        if (!grown) return 0;
        list->items = grown;
        list->capacity = capacity;
    }
    char *copy = malloc(length + 1);
    if (!copy) return 0;
    memcpy(copy, entry, length);
    copy[length] = 0;
    list->items[list->count++] = copy;
    list->items[list->count] = NULL;
    return 1;
}

/** 加一条 名字=值。 */
static int env_list_add(env_list *list, const char *name, const char *value) {
    size_t name_length = strlen(name), value_length = strlen(value);
    char *entry = malloc(name_length + 1 + value_length + 1);
    if (!entry) return 0;
    memcpy(entry, name, name_length);
    entry[name_length] = '=';
    memcpy(entry + name_length + 1, value, value_length + 1);
    int ok = env_list_push(list, entry, name_length + 1 + value_length);
    free(entry);
    return ok;
}

/** 设一条 名字=值：表里已经有同名项就原地替换（不重复，以这一条为准），没有就加在末尾。 */
static int env_list_set(env_list *list, const char *name, const char *value) {
    size_t name_length = strlen(name), value_length = strlen(value);
    char *entry = malloc(name_length + 1 + value_length + 1);
    if (!entry) return 0;
    memcpy(entry, name, name_length);
    entry[name_length] = '=';
    memcpy(entry + name_length + 1, value, value_length + 1);
    for (size_t i = 0; i < list->count; i++) {
        if (strncmp(list->items[i], name, name_length) == 0 && list->items[i][name_length] == '=') {
            free(list->items[i]);
            list->items[i] = entry;
            return 1;
        }
    }
    int ok = env_list_push(list, entry, name_length + 1 + value_length);
    free(entry);
    return ok;
}

/** 加一条 名字=a+b+c（拼出来的值用完就放）。 */
static int env_list_add_path(env_list *list, const char *name, const char *a, const char *b, const char *c) {
    char *value = join_parts(a, b, c);
    if (!value) return 0;
    int ok = env_list_add(list, name, value);
    free(value);
    return ok;
}

/**
 * 按文件头第 7 条拼工具的环境：固定几项 + 从 [caller] 继承白名单里的那些（其余一律不带）。
 * 成功返回 1（[out] 是 NULL 结尾的 "名字=值" 数组）；内存不够返回 0 并把 [out] 清空。
 */
static int tool_environment(const char *app_dir, const char *engine_dir, const char *native_dir, const char *name,
                            char *const caller[], env_list *out) {
    memset(out, 0, sizeof *out);
    if (!env_list_add_path(out, "PATH", app_dir, "/files/bin:/system/bin:/system/xbin", NULL)
        || !env_list_add_path(out, "ZCODE_CLI_GLIBC", engine_dir, "/glibc", NULL)
        || !env_list_add_path(out, "ZCODE_CLI_TOOLS", app_dir, "/files/cli", NULL)
        || !env_list_add_path(out, "ZCODE_CLI_HOME", app_dir, "/files/cli-home/", name)
        || !env_list_add_path(out, "ZCODE_GUARD_RULES", app_dir, "/files/run/guard-rules.json", NULL)
        || !env_list_add(out, "ZCODE_P26_APP_DIR", app_dir)
        || !env_list_add(out, "ZCODE_ENGINE_DIR", engine_dir)
        || !env_list_add(out, "ZCODE_NATIVE_DIR", native_dir)) {
        env_list_free(out);
        return 0;
    }
    for (size_t i = 0; caller && caller[i]; i++) {
        if (!inherit_env(caller[i])) continue;
        if (!env_list_push(out, caller[i], strlen(caller[i]))) {
            env_list_free(out);
            return 0;
        }
    }
    return 1;
}

/**
 * 规则文件里 cliPolicy 的两项（文件头第 4 条）：
 *   cliPolicy.appDir 必须和 [app_dir]（第 3 步推出来的 realpath）一致；
 *   cliPolicy.glibcDir 的真实路径必须在 <app_dir>/files/engine/ 下面、是个目录、里面有 libc.so.6，
 *   而且正好是 <engineDir>/glibc（engineDir 是它的上一级）。不自己扫 files/engine/ 里的目录猜版本。
 * 成功返回 1（[glibc_dir] / [engine_dir] 填好）；失败返回 0，原因在 [why]。
 */
static int resolve_cli_policy(const char *json, const char *app_dir,
                              char *glibc_dir, size_t glibc_capacity,
                              char *engine_dir, size_t engine_capacity,
                              const char **why) {
    *why = "";
    if (!json || !json[0]) {
        *why = "规则文件是空的";
        return 0;
    }
    const char *open = NULL, *close = NULL;
    if (!zc_cli_policy(json, &open, &close)) {
        *why = "规则文件里没有 cliPolicy";
        return 0;
    }
    char policy_app[PATH_MAX], raw_glibc[PATH_MAX];
    if (!zc_policy_string(open, close, "appDir", policy_app, sizeof policy_app)) {
        *why = "规则文件里没有 cliPolicy.appDir";
        return 0;
    }
    if (!app_dir || strcmp(policy_app, app_dir) != 0) {
        *why = "规则里的 cliPolicy.appDir 和这个 App 的目录对不上";
        return 0;
    }
    if (!zc_policy_string(open, close, "glibcDir", raw_glibc, sizeof raw_glibc)) {
        *why = "规则文件里没有 cliPolicy.glibcDir";
        return 0;
    }
    char real_glibc[PATH_MAX];
    if (!realpath(raw_glibc, real_glibc)) {
        *why = "规则里的 cliPolicy.glibcDir 不存在";
        return 0;
    }
    struct stat info;
    if (stat(real_glibc, &info) != 0 || !S_ISDIR(info.st_mode)) {
        *why = "规则里的 cliPolicy.glibcDir 不是目录";
        return 0;
    }
    size_t app_length = strlen(app_dir);
    static const char engine_tail[] = "/files/engine/";
    size_t tail_length = sizeof engine_tail - 1;
    size_t real_length = strlen(real_glibc);
    if (real_length <= app_length + tail_length
        || strncmp(real_glibc, app_dir, app_length) != 0
        || strncmp(real_glibc + app_length, engine_tail, tail_length) != 0) {
        *why = "规则里的 cliPolicy.glibcDir 不在 App 的 files/engine/ 下面";
        return 0;
    }
    char marker[PATH_MAX];
    int marker_length = snprintf(marker, sizeof marker, "%s/libc.so.6", real_glibc);
    if (marker_length <= 0 || (size_t)marker_length >= sizeof marker || access(marker, R_OK) != 0) {
        *why = "规则里的 cliPolicy.glibcDir 里没有 libc.so.6";
        return 0;
    }
    char parent[PATH_MAX];
    if (!parent_dir(real_glibc, parent, sizeof parent)) {
        *why = "推导 engineDir 失败";
        return 0;
    }
    char expected[PATH_MAX];
    int expected_length = snprintf(expected, sizeof expected, "%s/glibc", parent);
    if (expected_length <= 0 || (size_t)expected_length >= sizeof expected || strcmp(expected, real_glibc) != 0) {
        *why = "规则里的 cliPolicy.glibcDir 不是 engineDir/glibc";
        return 0;
    }
    size_t glibc_length = strlen(real_glibc), parent_length = strlen(parent);
    if (glibc_length + 1 > glibc_capacity || parent_length + 1 > engine_capacity) {
        *why = "路径太长";
        return 0;
    }
    memcpy(glibc_dir, real_glibc, glibc_length + 1);
    memcpy(engine_dir, parent, parent_length + 1);
    return 1;
}

/**
 * 注册表（<App>/files/cli/registry.json）里工具记录 [name]：
 *   返回 0：没有这个工具 / 读不懂；1：有，executable 填好且 kind 允许；
 *   2：有，但 kind 有值且不是 "glibc"；3：有，但没有可用的 executable（缺失、空、或者不是相对路径）。
 */
static int registry_record(const char *json, const char *name, char *executable, size_t capacity) {
    if (!json || !name || !executable || capacity == 0) return 0;
    const char *end = json + strlen(json);
    const char *open = NULL, *close = NULL;
    if (!zc_json_object(json, end, &open, &close)) return 0;
    const char *record = zc_json_key(open, close, name);
    if (!record) return 0;
    const char *record_open = NULL, *record_close = NULL;
    if (!zc_json_object(record, close, &record_open, &record_close)) return 0;
    const char *kind_value = zc_json_key(record_open, record_close, "kind");
    if (kind_value) {
        char kind[32];
        if (zc_json_string(kind_value, record_close, kind, sizeof kind) && kind[0] && strcmp(kind, "glibc") != 0) return 2;
    }
    const char *executable_value = zc_json_key(record_open, record_close, "executable");
    if (!executable_value || !zc_json_string(executable_value, record_close, executable, capacity) || !executable[0]) {
        executable[0] = 0;
        return 3;
    }
    if (!relative_program_ok(executable)) {
        executable[0] = 0;
        return 3;
    }
    return 1;
}

/**
 * App 的数据目录（文件头第 3 条）：按包名找 /data/data/<包名>、/data/user/0/<包名>、
 * /data/user/<uid/100000>/<包名>，取 realpath 后存在的真实目录；[env_value]（ZCODE_P26_APP_DIR）
 * 若存在且 realpath 后正好是其中之一也认。找不到返回 0。
 */
static int find_app_dir(const char *package, const char *env_value, char *out, size_t capacity) {
    char candidates[3][PATH_MAX];
    int candidate_count = 0;
    int length = snprintf(candidates[candidate_count], PATH_MAX, "/data/data/%s", package);
    if (length > 0 && (size_t)length < PATH_MAX) candidate_count++;
    length = snprintf(candidates[candidate_count], PATH_MAX, "/data/user/0/%s", package);
    if (length > 0 && (size_t)length < PATH_MAX) candidate_count++;
    length = snprintf(candidates[candidate_count], PATH_MAX, "/data/user/%lu/%s", (unsigned long)(getuid() / 100000u), package);
    if (length > 0 && (size_t)length < PATH_MAX) candidate_count++;
    char real_candidates[3][PATH_MAX];
    int real_count = 0;
    for (int i = 0; i < candidate_count; i++) {
        char resolved[PATH_MAX];
        if (!realpath(candidates[i], resolved)) continue;
        struct stat info;
        if (stat(resolved, &info) != 0 || !S_ISDIR(info.st_mode)) continue;
        int duplicate = 0;
        for (int k = 0; k < real_count; k++) {
            if (strcmp(real_candidates[k], resolved) == 0) {
                duplicate = 1;
                break;
            }
        }
        if (!duplicate) snprintf(real_candidates[real_count++], PATH_MAX, "%s", resolved);
    }
    if (env_value && env_value[0]) {
        char env_real[PATH_MAX];
        if (realpath(env_value, env_real)) {
            struct stat info;
            if (stat(env_real, &info) == 0 && S_ISDIR(info.st_mode)) {
                for (int k = 0; k < real_count; k++) {
                    if (strcmp(real_candidates[k], env_real) == 0 && strlen(env_real) + 1 <= capacity) {
                        memcpy(out, env_real, strlen(env_real) + 1);
                        return 1;
                    }
                }
            }
        }
    }
    if (real_count > 0 && strlen(real_candidates[0]) + 1 <= capacity) {
        memcpy(out, real_candidates[0], strlen(real_candidates[0]) + 1);
        return 1;
    }
    return 0;
}

/* ── cc 动作（1.7.4）：给外置工具编纯 C 库（目标 glibc） ───────────────────
 * 规则表在 <App>/files/run/guard-rules.json 的 cliPolicy.cc：
 *   glibcIncludes.<套>.{root, multiarch}；targets.<工具名>.{glibc, headers[], unavailable?}。
 * 只透传白名单里的 C 编译选项；产物必须是工作区里的相对 .so；头 / GCC 缺一样都不回落 TinyCC。
 */

#define ZC_CC_MESSAGE_LIMIT 8192
#define ZC_CC_MAX_HEADERS 16
#define ZC_CC_GCC_SUBDIR "lib/gcc/aarch64-linux-android/16"

typedef struct {
    int code;                        /* 0 = 可以 execve；否则是退出码 */
    char message[ZC_CC_MESSAGE_LIMIT];
    char executable[PATH_MAX];
    char **arguments;                /* argv（末尾 NULL），每项都是 malloc 出来的 */
    int argument_count;
    int argument_capacity;
} cc_result;

typedef struct {
    char glibc[32];
    char headers[ZC_CC_MAX_HEADERS][PATH_MAX];
    int header_count;
    char unavailable[4096];
    int has_unavailable;
} cc_target_info;

typedef struct {
    char root[PATH_MAX];
    char multiarch[PATH_MAX];
} cc_glibc_includes;

static void cc_format(char *buffer, size_t capacity, const char *format, ...) {
    if (!buffer || capacity == 0 || !format) return;
    va_list arguments;
    va_start(arguments, format);
    vsnprintf(buffer, capacity, format, arguments);
    va_end(arguments);
}

static void cc_append(char *buffer, size_t capacity, const char *text) {
    if (!buffer || capacity == 0 || !text) return;
    size_t used = strlen(buffer);
    if (used + 1 >= capacity) return;
    size_t room = capacity - used - 1;
    size_t length = strlen(text);
    if (length > room) length = room;
    memcpy(buffer + used, text, length);
    buffer[used + length] = 0;
}

static void cc_result_free(cc_result *result) {
    if (!result) return;
    for (int i = 0; i < result->argument_count; i++) free(result->arguments[i]);
    free(result->arguments);
    result->arguments = NULL;
    result->argument_count = 0;
    result->argument_capacity = 0;
}

static char *cc_dup(const char *text) {
    if (!text) text = "";
    size_t length = strlen(text);
    char *copy = malloc(length + 1);
    if (!copy) return NULL;
    memcpy(copy, text, length + 1);
    return copy;
}

static int cc_push_argument(cc_result *result, const char *text) {
    if (result->argument_count + 2 > result->argument_capacity) {
        int capacity = result->argument_capacity ? result->argument_capacity * 2 : 32;
        while (capacity < result->argument_count + 2) capacity *= 2;
        char **grown = realloc(result->arguments, (size_t)capacity * sizeof(char *));
        if (!grown) return 0;
        result->arguments = grown;
        result->argument_capacity = capacity;
    }
    char *copy = cc_dup(text);
    if (!copy) return 0;
    result->arguments[result->argument_count++] = copy;
    result->arguments[result->argument_count] = NULL;
    return 1;
}

static int cc_ends_with(const char *text, const char *suffix) {
    if (!text || !suffix) return 0;
    size_t text_length = strlen(text), suffix_length = strlen(suffix);
    return text_length >= suffix_length && memcmp(text + text_length - suffix_length, suffix, suffix_length) == 0;
}

static int cc_concat(char *out, size_t capacity, const char *a, const char *b) {
    if (!out || capacity == 0 || !a || !b) return 0;
    int length = snprintf(out, capacity, "%s%s", a, b);
    return length > 0 && (size_t)length < capacity;
}

/* 规则文件是很小的一行 JSON。下面几个小函数只在对象的最外层找键 / 列键，免得被嵌套对象里的同名键带偏。 */
static const char *cc_json_after_string(const char *cursor, const char *end) {
    if (!cursor || cursor >= end || *cursor != '"') return NULL;
    for (const char *scan = cursor + 1; scan < end; scan++) {
        if (*scan == '\\') {
            if (++scan >= end) return NULL;
            continue;
        }
        if (*scan == '"') return scan + 1;
    }
    return NULL;
}

static const char *cc_json_value_end(const char *cursor, const char *end) {
    cursor = zc_json_skip_space(cursor, end);
    if (!cursor || cursor >= end) return NULL;
    if (*cursor == '"') return cc_json_after_string(cursor, end);
    if (*cursor == '{' || *cursor == '[') {
        int depth = 0;
        for (const char *scan = cursor; scan < end; scan++) {
            if (*scan == '"') {
                scan = cc_json_after_string(scan, end);
                if (!scan) return NULL;
                scan--;
                continue;
            }
            if (*scan == '{' || *scan == '[') depth++;
            else if (*scan == '}' || *scan == ']') {
                depth--;
                if (depth == 0) return scan + 1;
            }
        }
        return NULL;
    }
    const char *scan = cursor;
    while (scan < end && *scan != ',' && *scan != '}' && *scan != ']' && *scan != ' ' && *scan != '\t' && *scan != '\n' && *scan != '\r') scan++;
    return scan > cursor ? scan : NULL;
}

/** 在对象 [open, close) 的最外层找键 [key]；返回值的起点，或者 NULL。 */
static const char *cc_json_member(const char *open, const char *close, const char *key) {
    if (!open || !close || !key) return NULL;
    const char *cursor = open;
    while (cursor < close) {
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor == '}') return NULL;
        if (*cursor == ',') {
            cursor++;
            continue;
        }
        if (*cursor != '"') return NULL;
        char name[256];
        const char *after_key = cc_json_after_string(cursor, close);
        if (!after_key || !zc_json_string(cursor, close, name, sizeof name)) return NULL;
        const char *colon = zc_json_skip_space(after_key, close);
        if (colon >= close || *colon != ':') return NULL;
        const char *value = zc_json_skip_space(colon + 1, close);
        const char *after_value = cc_json_value_end(value, close);
        if (!after_value) return NULL;
        if (strcmp(name, key) == 0) return value;
        cursor = after_value;
    }
    return NULL;
}

/** 把一个对象的顶层键按顺序拼成「a, b, c」；空对象写成「（无）」。 */
static void cc_json_describe_keys(const char *open, const char *close, char *out, size_t capacity) {
    if (!out || capacity == 0) return;
    out[0] = 0;
    const char *cursor = open;
    int first = 1;
    while (cursor < close) {
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor == '}') break;
        if (*cursor == ',') {
            cursor++;
            continue;
        }
        if (*cursor != '"') break;
        char name[256];
        const char *after_key = cc_json_after_string(cursor, close);
        if (!after_key) break;
        int named = zc_json_string(cursor, close, name, sizeof name);
        const char *colon = zc_json_skip_space(after_key, close);
        if (colon >= close || *colon != ':') break;
        const char *value = zc_json_skip_space(colon + 1, close);
        const char *after_value = cc_json_value_end(value, close);
        if (!after_value) break;
        if (named) {
            if (!first) cc_append(out, capacity, ", ");
            cc_append(out, capacity, name);
            first = 0;
        }
        cursor = after_value;
    }
    if (first) cc_append(out, capacity, "（无）");
}

/** 相对路径（给 -I / -isystem / -idirafter / -iquote / -include）：不能绝对、不能有 ..、解析后要在工作区里。 */
static int cc_relative_inside(const char *cwd_real, const char *workspace_real, const char *relative) {
    if (!relative || !relative[0] || relative[0] == '/' || has_dotdot_segment(relative)) return 0;
    if (!cwd_real || !cwd_real[0] || !workspace_real || !workspace_real[0]) return 0;
    char full[PATH_MAX];
    int length = snprintf(full, sizeof full, "%s/%s", cwd_real, relative);
    if (length <= 0 || (size_t)length >= sizeof full) return 0;
    char resolved[PATH_MAX];
    if (realpath(full, resolved)) return zc_under(resolved, workspace_real);
    // 还不存在（或者后半段还不存在）：把已经存在的那一段解析出来，堵住「软链指向工作区外」的路。
    char probe[PATH_MAX];
    snprintf(probe, sizeof probe, "%s", full);
    for (;;) {
        char *slash = strrchr(probe, '/');
        if (!slash) return 0;
        if (slash == probe) return realpath("/", resolved) != NULL && zc_under(resolved, workspace_real);
        *slash = 0;
        if (realpath(probe, resolved)) return zc_under(resolved, workspace_real);
    }
}

static int cc_is_cpp_source(const char *path) {
    static const char *const suffixes[] = {".cpp", ".cc", ".cxx", ".c++", ".C", ".hpp", ".hh", ".hxx", ".mm", ".mpp"};
    for (size_t i = 0; i < sizeof suffixes / sizeof suffixes[0]; i++) {
        if (cc_ends_with(path, suffixes[i])) return 1;
    }
    return 0;
}

static int cc_is_assembly_source(const char *path) {
    return cc_ends_with(path, ".s") || cc_ends_with(path, ".S");
}

static int cc_is_c_input(const char *path) {
    return cc_ends_with(path, ".c") || cc_ends_with(path, ".i") || cc_ends_with(path, ".o") || cc_ends_with(path, ".a");
}

/**
 * 解析用户参数（不含工具名）：只收 C（.c / .i / .o / .a）、白名单选项、恰好一个 -o。
 * 成功 0（[tokens] 是 malloc 出来的“允许透传的选项和输入文件”指针表，顺序原样；[output] 是 -o 的值）；
 * 失败返回 2（用法错 125 / 内存不够 71），原因在 [message]。
 */
static int cc_parse_args(int argc, char **argv, const char *cwd_real, const char *workspace_real,
                         char ***tokens_out, int *token_count_out,
                         char *output, size_t output_capacity,
                         char *message, size_t message_capacity) {
    if (tokens_out) *tokens_out = NULL;
    if (token_count_out) *token_count_out = 0;
    if (output && output_capacity) output[0] = 0;
    if (message && message_capacity) message[0] = 0;
    if (!output || output_capacity == 0 || !message || message_capacity == 0) return 2;
    if (argc <= 0) {
        cc_format(message, message_capacity, "用法：zc-tool cc <工具名> [选项…] <源文件.c…> -o <相对路径>.so\n");
        return 125;
    }
    int token_capacity = argc * 2 + 2;
    char **tokens = calloc((size_t)token_capacity, sizeof(char *));
    if (!tokens) {
        cc_format(message, message_capacity, "zc-tool：内存不够\n");
        return 71;
    }
    int token_count = 0, source_count = 0, output_seen = 0;
#define CC_ARGS_FAIL(code, ...) do { \
        cc_format(message, message_capacity, __VA_ARGS__); \
        free(tokens); \
        if (tokens_out) *tokens_out = NULL; \
        if (token_count_out) *token_count_out = 0; \
        output[0] = 0; \
        return (code); \
    } while (0)
    for (int i = 0; i < argc; i++) {
        const char *arg = argv[i];
        if (!arg || !arg[0]) CC_ARGS_FAIL(2, "zc-tool：参数里不能有空字符串。\n");
        if (arg[0] == '@') CC_ARGS_FAIL(2, "zc-tool：不支持 @文件（%s）：参数要直接写出来。\n", arg);
        if (arg[0] != '-' || arg[1] == 0) {
            if (cc_is_cpp_source(arg)) CC_ARGS_FAIL(2, "zc-tool：只支持 C；C++ 要等以后（%s）。\n", arg);
            if (cc_is_assembly_source(arg)) CC_ARGS_FAIL(2, "zc-tool：不支持汇编文件（%s）：只收 C 源文件（.c / .i）和目标文件（.o / .a）。\n", arg);
            if (!cc_is_c_input(arg)) CC_ARGS_FAIL(2, "zc-tool：不认识的输入文件（%s）：只收 .c / .i / .o / .a。\n", arg);
            tokens[token_count++] = argv[i];
            source_count++;
            continue;
        }
        if (strcmp(arg, "-o") == 0 || (arg[1] == 'o' && arg[2] != 0)) {
            const char *value;
            if (arg[2] != 0) {
                value = arg + 2;
            } else {
                if (i + 1 >= argc) CC_ARGS_FAIL(2, "zc-tool：-o 后面要跟输出路径。\n");
                value = argv[++i];
            }
            if (output_seen) CC_ARGS_FAIL(2, "zc-tool：只能有一个 -o（已经给了 %s）。\n", output);
            if (!value || !value[0]) CC_ARGS_FAIL(2, "zc-tool：-o 后面的输出路径不能是空的。\n");
            if (strlen(value) >= output_capacity) CC_ARGS_FAIL(2, "zc-tool：输出路径太长（%s）。\n", value);
            snprintf(output, output_capacity, "%s", value);
            output_seen = 1;
            continue;
        }
        if (arg[1] == 'I') {
            const char *value;
            if (arg[2] != 0) value = arg + 2;
            else {
                if (i + 1 >= argc) CC_ARGS_FAIL(2, "zc-tool：-I 后面要跟目录。\n");
                value = argv[++i];
            }
            if (!cc_relative_inside(cwd_real, workspace_real, value)) {
                CC_ARGS_FAIL(2, "zc-tool：-I 的目录不对（%s）：必须是工作区里的相对路径，不能以 / 开头、不能带 ..、不能指向工作区外。\n", value);
            }
            tokens[token_count++] = (char *)"-I";
            tokens[token_count++] = (char *)value;
            continue;
        }
        int matched_dir = 0;
        {
            static const char *const dir_options[] = {"-isystem", "-idirafter", "-iquote"};
            for (size_t k = 0; k < sizeof dir_options / sizeof dir_options[0]; k++) {
                const char *name = dir_options[k];
                size_t name_length = strlen(name);
                if (strncmp(arg, name, name_length) != 0) continue;
                const char *value;
                if (arg[name_length] != 0) value = arg + name_length;
                else {
                    if (i + 1 >= argc) CC_ARGS_FAIL(2, "zc-tool：%s 后面要跟目录。\n", name);
                    value = argv[++i];
                }
                if (!cc_relative_inside(cwd_real, workspace_real, value)) {
                    CC_ARGS_FAIL(2, "zc-tool：%s 的目录不对（%s）：必须是工作区里的相对路径，不能以 / 开头、不能带 ..、不能指向工作区外。\n", name, value);
                }
                tokens[token_count++] = (char *)name;
                tokens[token_count++] = (char *)value;
                matched_dir = 1;
                break;
            }
        }
        if (matched_dir) continue;
        if (strcmp(arg, "-include") == 0) {
            if (i + 1 >= argc) CC_ARGS_FAIL(2, "zc-tool：-include 后面要跟头文件。\n");
            const char *value = argv[++i];
            if (!cc_relative_inside(cwd_real, workspace_real, value)) {
                CC_ARGS_FAIL(2, "zc-tool：-include 的路径不对（%s）：必须是工作区里的相对路径，不能以 / 开头、不能带 ..、不能指向工作区外。\n", value);
            }
            tokens[token_count++] = (char *)"-include";
            tokens[token_count++] = (char *)value;
            continue;
        }
        if (arg[1] == 'D' || arg[1] == 'U') {
            if (arg[2] != 0) {
                tokens[token_count++] = (char *)arg;
            } else {
                if (i + 1 >= argc) CC_ARGS_FAIL(2, "zc-tool：%s 后面要跟宏。\n", arg);
                const char *value = argv[++i];
                if (!value[0]) CC_ARGS_FAIL(2, "zc-tool：%s 后面的宏不能是空的。\n", arg);
                tokens[token_count++] = (char *)arg;
                tokens[token_count++] = (char *)value;
            }
            continue;
        }
        if (arg[1] == 'O' || arg[1] == 'g') {
            tokens[token_count++] = (char *)arg;
            continue;
        }
        if (strncmp(arg, "-std=", 5) == 0) {
            if (arg[5] == 0) CC_ARGS_FAIL(2, "zc-tool：-std= 后面要跟标准名（比如 -std=c11）。\n");
            tokens[token_count++] = (char *)arg;
            continue;
        }
        if (arg[1] == 'x') {
            const char *language;
            if (arg[2] != 0) language = arg + 2;
            else {
                if (i + 1 >= argc) CC_ARGS_FAIL(2, "zc-tool：-x 后面要跟语言。\n");
                language = argv[++i];
            }
            if (strcmp(language, "c") == 0) {
                tokens[token_count++] = (char *)"-x";
                tokens[token_count++] = (char *)"c";
                continue;
            }
            if (strncmp(language, "c++", 3) == 0) CC_ARGS_FAIL(2, "zc-tool：只支持 C；C++ 要等以后（-x %s 不行）。\n", language);
            CC_ARGS_FAIL(2, "zc-tool：只支持 C（-x %s 不行）：只认 -x c。\n", language);
        }
        if (arg[1] == 'l') {
            const char *library = arg + 2;
            if (strcmp(library, "stdc++") == 0 || strcmp(library, "c++") == 0 || strcmp(library, "stdc++fs") == 0
                || strcmp(library, "supc++") == 0 || strcmp(library, "c++abi") == 0) {
                CC_ARGS_FAIL(2, "zc-tool：只支持 C；C++ 要等以后（不能带 %s）。\n", arg);
            }
            CC_ARGS_FAIL(2, "zc-tool：不能带 -l…（%s）：产物不能有 DT_NEEDED，glibc 的符号由加载它的工具提供。\n", arg);
        }
        if (arg[1] == 'L') CC_ARGS_FAIL(2, "zc-tool：不能带 -L…（%s）：不链接外部库，产物不能有 DT_NEEDED。\n", arg);
        if (strncmp(arg, "-Wl,", 4) == 0 || strcmp(arg, "-Xlinker") == 0 || strncmp(arg, "-specs", 6) == 0) {
            CC_ARGS_FAIL(2, "zc-tool：不能带链接器选项（%s）：链接方式由 zc-tool 定好，产物不能有 DT_NEEDED。\n", arg);
        }
        if (arg[1] == 'B') CC_ARGS_FAIL(2, "zc-tool：不能带 -B…（%s）：工具链路径由 zc-tool 定好。\n", arg);
        if (strcmp(arg, "-shared") == 0 || strcmp(arg, "-static") == 0 || strcmp(arg, "-nostdlib") == 0
            || strcmp(arg, "-nostdinc") == 0 || strcmp(arg, "-pipe") == 0) {
            CC_ARGS_FAIL(2, "zc-tool：不能自己带 %s：库的参数（-shared / -nostdlib / -fPIC / -O2）由 zc-tool 定好，免得产物形状不对。\n", arg);
        }
        CC_ARGS_FAIL(2, "zc-tool：不支持的选项（%s）。cc 只支持 C，允许透传的只有 -I / -isystem / -idirafter / -iquote / -D / -U / -include / -O* / -g* / -std=* / -x c。\n", arg);
    }
#undef CC_ARGS_FAIL
    if (!output_seen) {
        cc_format(message, message_capacity, "zc-tool：缺少 -o <相对路径>.so。用法：zc-tool cc <工具名> [选项…] <源文件.c…> -o <相对路径>.so\n");
        free(tokens);
        return 2;
    }
    if (source_count == 0) {
        cc_format(message, message_capacity, "zc-tool：至少要有一个源文件（.c / .i / .o / .a）。\n");
        free(tokens);
        output[0] = 0;
        return 2;
    }
    tokens[token_count] = NULL;
    *tokens_out = tokens;
    *token_count_out = token_count;
    return 0;
}

/**
 * 输出必须落在工作区里：相对路径、以 .so 结尾、不能有 ..、不能是已存在的非普通文件 / 软链；
 * cwd 自己和输出目录的 realpath 都必须在 [workspace_root] 里。成功 0（[absolute] 填绝对路径）；
 * 不合法 2；越界 / 软链逃逸 126。
 */
static int cc_output_path(const char *cwd, const char *workspace_root, const char *given,
                          char *absolute, size_t absolute_capacity,
                          char *message, size_t message_capacity) {
    if (absolute && absolute_capacity) absolute[0] = 0;
    if (!given || !given[0]) {
        cc_format(message, message_capacity, "zc-tool：输出路径不能为空（要给 -o <相对路径>.so）。\n");
        return 2;
    }
    if (given[0] == '/') {
        cc_format(message, message_capacity, "zc-tool：输出必须是工作区里的相对路径（%s）：不能以 / 开头。\n", given);
        return 2;
    }
    if (has_dotdot_segment(given)) {
        cc_format(message, message_capacity, "zc-tool：输出路径不能带 ..（%s）。\n", given);
        return 2;
    }
    if (!cc_ends_with(given, ".so") || strlen(given) <= 3) {
        cc_format(message, message_capacity, "zc-tool：输出必须是以 .so 结尾的文件（%s）。\n", given);
        return 2;
    }
    if (!absolute || absolute_capacity == 0) return 2;
    char cwd_real[PATH_MAX];
    if (!cwd || !cwd[0] || !realpath(cwd, cwd_real)) {
        cc_format(message, message_capacity, "zc-tool：当前目录不对（%s）。\n", cwd && cwd[0] ? cwd : "（空）");
        return 126;
    }
    char root_real[PATH_MAX];
    if (!workspace_root || !workspace_root[0] || !realpath(workspace_root, root_real) || !zc_is_directory(root_real)) {
        cc_format(message, message_capacity, "zc-tool：工作区目录不存在（%s），不能在那儿编库。\n",
                  workspace_root && workspace_root[0] ? workspace_root : "（空）");
        return 126;
    }
    if (!zc_under(cwd_real, root_real)) {
        cc_format(message, message_capacity, "zc-tool：当前目录不在工作区里（%s；工作区是 %s），不能在别处编库。\n", cwd_real, root_real);
        return 126;
    }
    const char *slash = strrchr(given, '/');
    char directory[PATH_MAX], base[PATH_MAX];
    if (slash) {
        size_t directory_length = (size_t)(slash - given);
        if (directory_length == 0 || directory_length >= sizeof directory) {
            cc_format(message, message_capacity, "zc-tool：输出路径不对（%s）。\n", given);
            return 2;
        }
        memcpy(directory, given, directory_length);
        directory[directory_length] = 0;
        if (snprintf(base, sizeof base, "%s", slash + 1) >= (int)sizeof base) {
            cc_format(message, message_capacity, "zc-tool：输出路径太长（%s）。\n", given);
            return 2;
        }
    } else {
        snprintf(directory, sizeof directory, ".");
        if (snprintf(base, sizeof base, "%s", given) >= (int)sizeof base) {
            cc_format(message, message_capacity, "zc-tool：输出路径太长（%s）。\n", given);
            return 2;
        }
    }
    if (!base[0] || strcmp(base, ".") == 0 || strcmp(base, "..") == 0) {
        cc_format(message, message_capacity, "zc-tool：输出文件名不对（%s）。\n", given);
        return 2;
    }
    char dir_abs[PATH_MAX];
    if (strcmp(directory, ".") == 0) {
        snprintf(dir_abs, sizeof dir_abs, "%s", cwd_real);
    } else if (snprintf(dir_abs, sizeof dir_abs, "%s/%s", cwd_real, directory) >= (int)sizeof dir_abs) {
        cc_format(message, message_capacity, "zc-tool：输出路径太长（%s）。\n", given);
        return 2;
    }
    char dir_real[PATH_MAX];
    if (!realpath(dir_abs, dir_real)) {
        cc_format(message, message_capacity, "zc-tool：输出的目录不存在（%s）：不自动建目录（%s）。\n", dir_abs, given);
        return 2;
    }
    struct stat info;
    if (stat(dir_real, &info) != 0 || !S_ISDIR(info.st_mode)) {
        cc_format(message, message_capacity, "zc-tool：输出的目录不是目录（%s）。\n", dir_abs);
        return 2;
    }
    if (!zc_under(dir_real, root_real)) {
        cc_format(message, message_capacity, "zc-tool：输出目录不在工作区里（%s；工作区是 %s）：不把产物写到工作区外。\n", dir_real, root_real);
        return 126;
    }
    if (snprintf(absolute, absolute_capacity, "%s/%s", dir_real, base) >= (int)absolute_capacity) {
        cc_format(message, message_capacity, "zc-tool：输出路径太长（%s）。\n", given);
        return 2;
    }
    struct stat target;
    if (lstat(absolute, &target) == 0) {
        if (S_ISLNK(target.st_mode)) {
            cc_format(message, message_capacity, "zc-tool：输出路径是符号链接（%s）：不跟随符号链接写文件。\n", absolute);
            return 126;
        }
        if (!S_ISREG(target.st_mode)) {
            cc_format(message, message_capacity, "zc-tool：输出路径已存在且不是普通文件（%s）。\n", absolute);
            return 2;
        }
        // 已存在的普通 .so 可以覆盖。
    } else if (errno != ENOENT) {
        cc_format(message, message_capacity, "zc-tool：看不了输出路径（%s）：%s。\n", absolute, strerror(errno));
        return 2;
    }
    return 0;
}

/** 规则里 targets.<工具名> 的对象：glibc、headers（[] 合法）、可选的 unavailable。 */
static int cc_parse_target(const char *open, const char *close, const char *tool,
                           cc_target_info *target, char *message, size_t message_capacity) {
    memset(target, 0, sizeof *target);
    const char *glibc_value = cc_json_member(open, close, "glibc");
    if (!glibc_value || !zc_json_string(glibc_value, close, target->glibc, sizeof target->glibc) || !target->glibc[0]) {
        cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 cc 目标缺 glibc（%s 里）。\n", tool, "cliPolicy.cc.targets");
        return 127;
    }
    const char *headers_value = cc_json_member(open, close, "headers");
    if (!headers_value) {
        cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 cc 目标缺 headers（cliPolicy.cc.targets.%s）。\n", tool, tool);
        return 127;
    }
    const char *cursor = zc_json_skip_space(headers_value, close);
    if (cursor >= close || *cursor != '[') {
        cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 cc headers 不是数组。\n", tool);
        return 127;
    }
    cursor = zc_json_skip_space(cursor + 1, close);
    if (cursor < close && *cursor == ']') {
        target->header_count = 0;
    } else {
        int count = zc_json_string_array(headers_value, close, &target->headers[0][0], PATH_MAX, ZC_CC_MAX_HEADERS);
        if (count <= 0) {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 cc headers 读不懂（或者太多）。\n", tool);
            return 127;
        }
        target->header_count = count;
    }
    const char *unavailable_value = cc_json_member(open, close, "unavailable");
    if (unavailable_value
        && zc_json_string(unavailable_value, close, target->unavailable, sizeof target->unavailable)
        && target->unavailable[0]) {
        target->has_unavailable = 1;
    }
    return 0;
}

/** 头目录：glibcIncludes[glibc].root / .multiarch 和 headers 每一项都要是已经存在的绝对目录；缺哪项报哪项（127）。 */
static int cc_check_headers(const char *cc_open, const char *cc_close, const cc_target_info *target,
                            cc_glibc_includes *out, char *message, size_t message_capacity) {
    memset(out, 0, sizeof *out);
    const char *includes_value = zc_json_key(cc_open, cc_close, "glibcIncludes");
    const char *includes_open = NULL, *includes_close = NULL;
    if (!includes_value || !zc_json_object(includes_value, cc_close, &includes_open, &includes_close)) {
        cc_format(message, message_capacity, "zc-tool：规则文件里没有 cliPolicy.cc.glibcIncludes，编不了。\n");
        return 127;
    }
    const char *suite_value = cc_json_member(includes_open, includes_close, target->glibc);
    const char *suite_open = NULL, *suite_close = NULL;
    if (!suite_value || !zc_json_object(suite_value, includes_close, &suite_open, &suite_close)) {
        cc_format(message, message_capacity, "zc-tool：规则文件里没有 glibc %s 的头文件目录（cliPolicy.cc.glibcIncludes.%s）。\n",
                  target->glibc, target->glibc);
        return 127;
    }
    const char *value = cc_json_member(suite_open, suite_close, "root");
    if (!value || !zc_json_string(value, suite_close, out->root, sizeof out->root)) out->root[0] = 0;
    value = cc_json_member(suite_open, suite_close, "multiarch");
    if (!value || !zc_json_string(value, suite_close, out->multiarch, sizeof out->multiarch)) out->multiarch[0] = 0;
    char missing[4096] = "";
    int missing_count = 0;
    const char *required[2 + ZC_CC_MAX_HEADERS];
    int required_count = 0;
    required[required_count++] = out->root;
    required[required_count++] = out->multiarch;
    for (int i = 0; i < target->header_count; i++) required[required_count++] = target->headers[i];
    for (int i = 0; i < required_count; i++) {
        const char *path = required[i];
        if (path && path[0] && path[0] == '/' && zc_is_directory(path)) continue;
        if (missing_count > 0) cc_append(missing, sizeof missing, "；");
        cc_append(missing, sizeof missing, path && path[0] ? path : "（空路径）");
        missing_count++;
    }
    if (missing_count > 0) {
        cc_format(message, message_capacity,
                  "zc-tool：缺头文件目录（这个安装包里没有，或者引擎还没解压出来）：%s。不自动下载、不自动重装。请重新安装 App，或者到「设置 → CLI」里重新安装工具。\n",
                  missing);
        return 127;
    }
    return 0;
}

/** 去掉 gcc-home 文件内容两头的空白 / 换行（只取第一行）。 */
static void cc_trim_marker(char *text) {
    if (!text) return;
    char *start = text;
    while (*start == ' ' || *start == '\t' || *start == '\r' || *start == '\n') start++;
    if (start != text) memmove(text, start, strlen(start) + 1);
    char *newline = strchr(text, '\n');
    if (newline) *newline = 0;
    size_t length = strlen(text);
    while (length > 0 && (text[length - 1] == ' ' || text[length - 1] == '\t' || text[length - 1] == '\r')) text[--length] = 0;
}

/** files/gcc/<版本>/ 里按 mtime 最新的目录（和 shell 里 ls -dt files/gcc/星/ 取第一个同一个意思）。 */
static int cc_newest_gcc_dir(const char *files_dir, char *out, size_t capacity) {
    char base[PATH_MAX];
    if (!cc_concat(base, sizeof base, files_dir, "/gcc")) return 0;
    DIR *directory = opendir(base);
    if (!directory) return 0;
    int directory_fd = dirfd(directory);
    if (directory_fd >= 0) fcntl(directory_fd, F_SETFD, FD_CLOEXEC);
    char best[256] = "";
    time_t best_time = 0;
    int found = 0;
    struct dirent *entry;
    while ((entry = readdir(directory)) != NULL) {
        if (entry->d_name[0] == '.' || strcmp(entry->d_name, "current") == 0) continue;
        char candidate[PATH_MAX];
        if (snprintf(candidate, sizeof candidate, "%s/%s", base, entry->d_name) >= (int)sizeof candidate) continue;
        struct stat info;
        if (lstat(candidate, &info) != 0 || !S_ISDIR(info.st_mode)) continue;
        if (!found || info.st_mtime > best_time
            || (info.st_mtime == best_time && strcmp(entry->d_name, best) > 0)) {
            found = 1;
            best_time = info.st_mtime;
            snprintf(best, sizeof best, "%s", entry->d_name);
        }
    }
    closedir(directory);
    if (!found) return 0;
    int length = snprintf(out, capacity, "%s/%s", base, best);
    return length > 0 && (size_t)length < capacity;
}

/**
 * GCC 数据根：优先读 files/gcc/current 稳定视图（和 CMake 的 zc-gcc/zc-g++ wrapper 一致）；
 * current 存在但目标无效时不回落旧 marker。旧安装没有 current 时才回退到 files/run/gcc-home，
 * 再否则取 files/gcc/<版本>/ 里最新的；同时要求 <files>/bin/gcc 可执行 和
 * <root>/lib/gcc/aarch64-linux-android/16/ 存在。缺就 127，绝不回落 TinyCC。
 */
static int cc_find_gcc(const char *app_dir, char *gcc_bin, size_t gcc_bin_capacity,
                       char *gcc_root, size_t gcc_root_capacity,
                       char *message, size_t message_capacity) {
    char files_dir[PATH_MAX];
    if (!cc_concat(files_dir, sizeof files_dir, app_dir, "/files")) {
        cc_format(message, message_capacity, "zc-tool：路径太长（%s/files）。\n", app_dir);
        return 127;
    }
    if (!cc_concat(gcc_bin, gcc_bin_capacity, files_dir, "/bin/gcc")) {
        cc_format(message, message_capacity, "zc-tool：路径太长（%s/bin/gcc）。\n", files_dir);
        return 127;
    }
    if (gcc_root_capacity > 0) gcc_root[0] = 0;
    char marker_path[PATH_MAX];
    if (!cc_concat(marker_path, sizeof marker_path, files_dir, "/run/gcc-home")) {
        cc_format(message, message_capacity, "zc-tool：路径太长（%s/run/gcc-home）。\n", files_dir);
        return 127;
    }
    char current_root[PATH_MAX];
    int current_present = 0;
    if (cc_concat(current_root, sizeof current_root, files_dir, "/gcc/current")) {
        struct stat current_info;
        if (lstat(current_root, &current_info) == 0) {
            current_present = 1;
            char current_lib[PATH_MAX];
            if (!cc_concat(current_lib, sizeof current_lib, current_root, "/" ZC_CC_GCC_SUBDIR)
                || !zc_is_directory(current_lib)) {
                cc_format(message, message_capacity,
                          "zc-tool：files/gcc/current 稳定视图无效（缺少 " ZC_CC_GCC_SUBDIR "），不回落旧 gcc-home。\n");
                return 127;
            }
            if (snprintf(gcc_root, gcc_root_capacity, "%s", current_root) >= (int)gcc_root_capacity) {
                gcc_root[0] = 0;
                cc_format(message, message_capacity, "zc-tool：files/gcc/current 路径太长。\n");
                return 127;
            }
        }
    }
    if (!current_present) {
        read_out_of_memory = 0;
        char *marker = read_whole_file(marker_path);
        if (!marker && read_out_of_memory) {
            cc_format(message, message_capacity, "zc-tool：内存不够\n");
            return 71;
        }
        if (marker) {
            cc_trim_marker(marker);
            if (marker[0] && snprintf(gcc_root, gcc_root_capacity, "%s", marker) >= (int)gcc_root_capacity) {
                gcc_root[0] = 0;
                free(marker);
                cc_format(message, message_capacity, "zc-tool：gcc-home 里的路径太长。\n");
                return 127;
            }
            free(marker);
        }
        if (!gcc_root[0] && !cc_newest_gcc_dir(files_dir, gcc_root, gcc_root_capacity)) gcc_root[0] = 0;
    }
    struct stat bin_info;
    int bin_ok = stat(gcc_bin, &bin_info) == 0 && S_ISREG(bin_info.st_mode) && access(gcc_bin, X_OK) == 0;
    char target_dir[PATH_MAX] = "";
    int root_ok = gcc_root[0] && cc_concat(target_dir, sizeof target_dir, gcc_root, "/" ZC_CC_GCC_SUBDIR)
                  && zc_is_directory(target_dir);
    if (!bin_ok || !root_ok) {
        if (!bin_ok && !root_ok) {
            cc_format(message, message_capacity,
                      "zc-tool：这个安装包里没带 GCC（%s 不可执行，%s 也不存在），编不了。不会回落 TinyCC。\n",
                      gcc_bin, gcc_root[0] ? target_dir : (char *)"files/gcc/*/lib/gcc/aarch64-linux-android/16");
        } else if (!bin_ok) {
            cc_format(message, message_capacity, "zc-tool：这个安装包里没带 GCC（找不到可执行的 %s），编不了。不会回落 TinyCC。\n", gcc_bin);
        } else {
            cc_format(message, message_capacity, "zc-tool：这个安装包里没带 GCC（%s 不存在；数据目录是 %s，看 %s），编不了。不会回落 TinyCC。\n",
                      target_dir, gcc_root[0] ? gcc_root : "（空）", marker_path);
        }
        return 127;
    }
    return 0;
}

/** 按固定配方拼 gcc 的 argv（顺序见文件头 / 任务契约）。成功 0；内存不够 71；路径太长 127。 */
static int cc_build_recipe(cc_result *result, const char *app_dir, const char *gcc_bin, const char *gcc_root,
                           const cc_glibc_includes *includes, const cc_target_info *target,
                           char *const *tokens, int token_count, const char *output_abs,
                           char *message, size_t message_capacity) {
    char files_bin[PATH_MAX + 8], gcc_lib[PATH_MAX + 64], value[PATH_MAX + 64];
    if (!cc_concat(files_bin, sizeof files_bin, app_dir, "/files/bin/")
        || !cc_concat(gcc_lib, sizeof gcc_lib, gcc_root, "/" ZC_CC_GCC_SUBDIR)) {
        cc_format(message, message_capacity, "zc-tool：路径太长。\n");
        return 127;
    }
    if (snprintf(result->executable, sizeof result->executable, "%s", gcc_bin) >= (int)sizeof result->executable) {
        cc_format(message, message_capacity, "zc-tool：路径太长。\n");
        return 127;
    }
#define CC_RECIPE_PUSH(text) do { \
        if (!cc_push_argument(result, (text))) { \
            cc_format(message, message_capacity, "zc-tool：内存不够\n"); \
            return 71; \
        } \
    } while (0)
#define CC_RECIPE_JOIN(prefix, suffix) do { \
        if (!cc_concat(value, sizeof value, (prefix), (suffix))) { \
            cc_format(message, message_capacity, "zc-tool：路径太长。\n"); \
            return 127; \
        } \
        CC_RECIPE_PUSH(value); \
    } while (0)
    CC_RECIPE_PUSH(gcc_bin);
    if (snprintf(value, sizeof value, "-B%s", files_bin) >= (int)sizeof value) {
        cc_format(message, message_capacity, "zc-tool：路径太长。\n");
        return 127;
    }
    CC_RECIPE_PUSH(value);
    if (snprintf(value, sizeof value, "-B%s/", gcc_lib) >= (int)sizeof value) {
        cc_format(message, message_capacity, "zc-tool：路径太长。\n");
        return 127;
    }
    CC_RECIPE_PUSH(value);
    CC_RECIPE_PUSH("-nostdinc");
    CC_RECIPE_PUSH("-isystem");
    CC_RECIPE_JOIN(gcc_lib, "/include");
    CC_RECIPE_PUSH("-isystem");
    CC_RECIPE_JOIN(gcc_lib, "/include-fixed");
    CC_RECIPE_PUSH("-isystem");
    CC_RECIPE_PUSH(includes->root);
    CC_RECIPE_PUSH("-isystem");
    CC_RECIPE_PUSH(includes->multiarch);
    for (int i = 0; i < target->header_count; i++) {
        CC_RECIPE_PUSH("-isystem");
        CC_RECIPE_PUSH(target->headers[i]);
    }
    CC_RECIPE_PUSH("-U__ANDROID__");
    CC_RECIPE_PUSH("-U__ANDROID_API__");
    CC_RECIPE_PUSH("-U__ANDROID_MIN_SDK_VERSION__");
    CC_RECIPE_PUSH("-U__BIONIC__");
    CC_RECIPE_PUSH("-fno-stack-protector");
    CC_RECIPE_PUSH("-fPIC");
    CC_RECIPE_PUSH("-O2");
    CC_RECIPE_PUSH("-shared");
    CC_RECIPE_PUSH("-nostdlib");
    for (int i = 0; i < token_count; i++) CC_RECIPE_PUSH(tokens[i]);
    char libgcc[PATH_MAX + 64];
    if (cc_concat(libgcc, sizeof libgcc, gcc_lib, "/libgcc.a")) {
        struct stat info;
        if (stat(libgcc, &info) == 0 && S_ISREG(info.st_mode) && access(libgcc, R_OK) == 0) CC_RECIPE_PUSH(libgcc);
    }
    CC_RECIPE_PUSH("-o");
    CC_RECIPE_PUSH(output_abs);
#undef CC_RECIPE_JOIN
#undef CC_RECIPE_PUSH
    return 0;
}

/**
 * cc 的“计划”阶段：从规则文件 / 注册表 / 文件系统把参数、输出路径、头、GCC 根和完整 argv 算出来（不 exec、不碰文件）。
 * 返回 0 表示可以 execve（[result] 填好）；否则返回退出码并填好 [result].message。
 * 调用方负责 cc_result_free。
 */
static int cc_plan(const char *app_dir, const char *cwd, int argc, char **argv, cc_result *result) {
    memset(result, 0, sizeof *result);
    if (!argc || !argv || !argv[0]) {
        cc_format(result->message, sizeof result->message, "用法：zc-tool cc <工具名> [选项…] <源文件.c…> -o <相对路径>.so\n");
        result->code = 125;
        return result->code;
    }
    if (!app_dir || !app_dir[0]) {
        cc_format(result->message, sizeof result->message, "zc-tool：找不到这个 App 的数据目录。\n");
        result->code = 126;
        return result->code;
    }
    const char *tool = argv[0];
    char *rules_text = NULL;
    char **tokens = NULL;
    int code = 0;
    char rules_path[PATH_MAX];
    if (snprintf(rules_path, sizeof rules_path, "%s/files/run/guard-rules.json", app_dir) >= (int)sizeof rules_path) {
        cc_format(result->message, sizeof result->message, "zc-tool：路径太长（%s/files/run/guard-rules.json）。\n", app_dir);
        code = 126;
        goto finish;
    }
    read_out_of_memory = 0;
    rules_text = read_whole_file(rules_path);
    if (!rules_text) {
        if (read_out_of_memory) {
            cc_format(result->message, sizeof result->message, "zc-tool：内存不够\n");
            code = 71;
        } else {
            cc_format(result->message, sizeof result->message,
                      "zc-tool：护栏的规则文件还没写出来（%s）。cc 要用它找头目录和输出范围，等引擎启动完再试。\n", rules_path);
            code = 127;
        }
        goto finish;
    }
    const char *policy_open = NULL, *policy_close = NULL;
    if (!zc_cli_policy(rules_text, &policy_open, &policy_close)) {
        cc_format(result->message, sizeof result->message, "zc-tool：规则文件里没有 cliPolicy（%s），cc 用不了。\n", rules_path);
        code = 127;
        goto finish;
    }
    char workspace_root[PATH_MAX];
    if (!zc_policy_string(policy_open, policy_close, "workspaceRoot", workspace_root, sizeof workspace_root) || !workspace_root[0]) {
        cc_format(result->message, sizeof result->message, "zc-tool：规则文件里没有 cliPolicy.workspaceRoot（%s），cc 不知道工作区在哪儿。\n", rules_path);
        code = 127;
        goto finish;
    }
    const char *cc_value = zc_json_key(policy_open, policy_close, "cc");
    const char *cc_open = NULL, *cc_close = NULL;
    if (!cc_value || !zc_json_object(cc_value, policy_close, &cc_open, &cc_close)) {
        cc_format(result->message, sizeof result->message, "zc-tool：规则文件里没有 cliPolicy.cc（%s）；这个引擎版本还不支持 cc，或者规则文件不完整。\n", rules_path);
        code = 127;
        goto finish;
    }
    const char *targets_value = zc_json_key(cc_open, cc_close, "targets");
    const char *targets_open = NULL, *targets_close = NULL;
    if (!targets_value || !zc_json_object(targets_value, cc_close, &targets_open, &targets_close)) {
        cc_format(result->message, sizeof result->message, "zc-tool：规则文件里没有 cliPolicy.cc.targets（%s）。\n", rules_path);
        code = 127;
        goto finish;
    }
    if (!plain_tool_name(tool)) {
        char available[1024] = "";
        cc_json_describe_keys(targets_open, targets_close, available, sizeof available);
        cc_format(result->message, sizeof result->message,
                  "zc-tool：cc 的工具名不对（%s）：不能为空、不能带斜杠、不能是 . 或 ..、不能以 - 开头。可用的 cc 目标：%s。\n",
                  tool ? tool : "", available);
        code = 127;
        goto finish;
    }
    const char *target_value = cc_json_member(targets_open, targets_close, tool);
    const char *target_open = NULL, *target_close = NULL;
    if (!target_value || !zc_json_object(target_value, targets_close, &target_open, &target_close)) {
        char available[1024] = "";
        cc_json_describe_keys(targets_open, targets_close, available, sizeof available);
        cc_format(result->message, sizeof result->message, "zc-tool：cc 不支持工具「%s」。可用的 cc 目标：%s。\n", tool, available);
        code = 127;
        goto finish;
    }
    cc_target_info target;
    code = cc_parse_target(target_open, target_close, tool, &target, result->message, sizeof result->message);
    if (code != 0) goto finish;
    char registry_path[PATH_MAX];
    if (snprintf(registry_path, sizeof registry_path, "%s/files/cli/registry.json", app_dir) >= (int)sizeof registry_path) {
        cc_format(result->message, sizeof result->message, "zc-tool：路径太长（%s/files/cli/registry.json）。\n", app_dir);
        code = 126;
        goto finish;
    }
    read_out_of_memory = 0;
    char *registry_text = read_whole_file(registry_path);
    if (!registry_text && read_out_of_memory) {
        cc_format(result->message, sizeof result->message, "zc-tool：内存不够\n");
        code = 71;
        goto finish;
    }
    char record_executable[PATH_MAX] = "";
    int record_state = registry_text ? registry_record(registry_text, tool, record_executable, sizeof record_executable) : 0;
    free(registry_text);
    if (record_state == 0) {
        cc_format(result->message, sizeof result->message, "zc-tool：没有装「%s」。请到「设置 → CLI」里点开它的介绍安装。\n", tool);
        code = 127;
        goto finish;
    }
    char disabled_path[PATH_MAX];
    if (snprintf(disabled_path, sizeof disabled_path, "%s/files/cli/.disabled/%s", app_dir, tool) < (int)sizeof disabled_path) {
        struct stat disabled_info;
        if (lstat(disabled_path, &disabled_info) == 0) {
            cc_format(result->message, sizeof result->message,
                      "zc-tool：「%s」在「设置 → CLI」里被停用了，现在不能编扩展。请到那里把开关打开。\n", tool);
            code = 126;
            goto finish;
        }
    }
    if (record_state == 2) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：「%s」不是官方 Linux 版（glibc）的程序，编不了扩展。这一版只支持官方 Linux 版的工具。\n", tool);
        code = 127;
        goto finish;
    }
    if (record_state == 3) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：「%s」的安装记录不完整（入口不对）。请到「设置 → CLI」里删掉再装一次。\n", tool);
        code = 127;
        goto finish;
    }
    if (target.has_unavailable) {
        cc_format(result->message, sizeof result->message, "zc-tool：「%s」这次编不了：%s\n", tool, target.unavailable);
        code = 127;
        goto finish;
    }
    if (argc < 2) {
        cc_format(result->message, sizeof result->message, "用法：zc-tool cc <工具名> [选项…] <源文件.c…> -o <相对路径>.so\n");
        code = 125;
        goto finish;
    }
    char cwd_real[PATH_MAX], workspace_real[PATH_MAX];
    if (!cwd || !cwd[0] || !realpath(cwd, cwd_real)) {
        cc_format(result->message, sizeof result->message, "zc-tool：当前目录不对（%s）。\n", cwd && cwd[0] ? cwd : "（空）");
        code = 126;
        goto finish;
    }
    workspace_real[0] = 0;
    if (workspace_root[0] == '/' && realpath(workspace_root, workspace_real)) {
        if (!zc_is_directory(workspace_real)) workspace_real[0] = 0;
    }
    char output_given[PATH_MAX] = "";
    int token_count = 0;
    code = cc_parse_args(argc - 1, argv + 1, cwd_real, workspace_real, &tokens, &token_count,
                         output_given, sizeof output_given, result->message, sizeof result->message);
    if (code != 0) goto finish;
    char output_abs[PATH_MAX];
    code = cc_output_path(cwd, workspace_root, output_given, output_abs, sizeof output_abs, result->message, sizeof result->message);
    if (code != 0) goto finish;
    cc_glibc_includes includes;
    code = cc_check_headers(cc_open, cc_close, &target, &includes, result->message, sizeof result->message);
    if (code != 0) goto finish;
    char gcc_bin[PATH_MAX], gcc_root[PATH_MAX];
    code = cc_find_gcc(app_dir, gcc_bin, sizeof gcc_bin, gcc_root, sizeof gcc_root, result->message, sizeof result->message);
    if (code != 0) goto finish;
    code = cc_build_recipe(result, app_dir, gcc_bin, gcc_root, &includes, &target, tokens, token_count,
                           output_abs, result->message, sizeof result->message);
finish:
    free(tokens);
    free(rules_text);
    result->code = code;
    return code;
}

static int cc_main(int argc, char **argv) {
    char self[PATH_MAX] = "", self_real[PATH_MAX];
    if (!own_path(self, sizeof self) || !realpath(self, self_real)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self[0] ? self : "读不到 /proc/self/exe");
        return 126;
    }
    char package[256];
    if (!app_package_from_self(self_real, package, sizeof package)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self_real);
        return 126;
    }
    char app_dir[PATH_MAX];
    if (!find_app_dir(package, getenv("ZCODE_P26_APP_DIR"), app_dir, sizeof app_dir)) {
        fprintf(stderr, "zc-tool：找不到这个 App 的数据目录（包名 %s）\n", package);
        return 126;
    }
    char cwd[PATH_MAX];
    if (!getcwd(cwd, sizeof cwd)) {
        fprintf(stderr, "zc-tool：读不到当前目录：%s\n", strerror(errno));
        return 126;
    }
    cc_result result;
    int code = cc_plan(app_dir, cwd, argc - 2, argv + 2, &result);
    if (code != 0) {
        if (result.message[0]) fputs(result.message, stderr);
        cc_result_free(&result);
        return code;
    }
    // 环境沿用调用方的（gcc 是 bionic 子进程，TMPDIR / PATH 都靠它）；不 fork、不改 stdio。
    execve(result.executable, result.arguments, environ);
    int saved = errno;
    fprintf(stderr, "zc-tool：起不了 GCC（%s）：%s\n", result.executable, strerror(saved));
    cc_result_free(&result);
    return 126;
}

/* ── builtin 动作（1.7.4）：外置工具调内置命令（只放行第一批十个） ──────────
 * 用法：`zc-tool builtin <命令> [参数…]`
 *
 * 放行的只有 make / git / node / jq / rg / tree / patch / zip / xz / 7zz（白名单写死在这里；规则文件里就算有别的
 * 命令条目也认不出来 → 126）。目标程序固定 <App>/files/bin/<命令>（不从环境、不从规则取路径）。
 *
 * 规则表在 <App>/files/run/guard-rules.json 的 cliPolicy.builtin.<命令>.env（和 tools / cc 平级）：
 *   - 规则文件不存在 / 读不了 → 127（和 run 同口径）；内存不够 71。
 *   - 没有 cliPolicy.builtin、没有这个命令的条目、env 格式不对、危险变量名、超容量 → 126；
 *     **失败关闭**：绝不回退到入口里自带的默认表。
 *   - 环境从零拼：固定给 LD_PRELOAD=<nativeDir>/libzcguard.so、ZCODE_GUARD_RULES=<规则文件>、ZCODE_P26_APP_DIR、
 *     ZCODE_ENGINE_DIR、ZCODE_NATIVE_DIR；ZCODE_PROJECT_DIR 只在调用方有值时原样带上；加上规则表里这个命令的
 *     固定 env；再从调用方继承 inherit_env 白名单（LC_*、LANG、TZ、TERM、SHELL、USER、LOGNAME、PWD、代理、
 *     ZC_DNS、ANDROID_ROOT、ANDROID_DATA）。调用方的 LD_* / NODE_OPTIONS / NODE_EXTRA_CA_CERTS /
 *     ZCODE_GUARD_MODE / ZCODE_CLI_* / 两把令牌 / 其它 ZCODE_* 一律不带。
 *   - 危险变量名硬拒（规则表里出现就是规则写错）：LD_*、GCONV_PATH、LOCPATH、NLSPATH、HOSTALIASES、
 *     GLIBC_TUNABLES、ZC_*、ZCODE_GUARD_*、NODE_OPTIONS、NODE_EXTRA_CA_CERTS、BASH_ENV、ENV、PYTHON*、PIP_*、
 *     SSL_CERT_*。
 *   - HOME / TMPDIR：按规则表里的值（<App>/cache/builtin/<命令>/home、.../tmp），逐级 lstat / realpath 建目录、
 *     0700，父级不能是符号链接，最终真实路径必须落回 <App> 下面；只能落在 <App>/cache/builtin/<命令> 下面
 *     （绝不能指到 files/home 或 files/cli-home）；建不出来 → 126，不运行。
 *   - 执行：直接 execve 目标程序（不 fork、不 chdir、不改 stdio，PID 不变，退出码 / 信号原样透传）；
 *     argv[0] 就是命令名（basename 是命令名，git 按名字办事）。打开的 fd 都是 O_CLOEXEC；除了建 HOME / TMPDIR
 *     目录不写任何文件。
 *
 * 必须知道的三件事（不是缺陷）：
 *   1. 内置子进程跑的是**整机护栏**（rw 含 App 目录和 Download，能读引擎、别的项目），比外置工具自己的窄权限宽。
 *   2. 白名单**不是隔离**：放行 make / node 之后，它们的子孙照样能按 PATH 或绝对路径执行 files/bin 里任何程序。
 *   3. builtin **不改工具进程的 PATH**：工具必须显式调入口（cli_run 起的进程里 PATH 没有 files/bin，
 *      要写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`）。
 */

#define ZC_BUILTIN_MAX_ENV 32
#define ZC_BUILTIN_VALUE_LIMIT 1024
#define ZC_BUILTIN_NAME_LIMIT 64
#define ZC_BUILTIN_MESSAGE_LIMIT 8192

static const char *const zc_builtin_commands[] = {
    "make", "git", "node", "jq", "rg", "tree", "patch", "zip", "xz", "7zz",
};
#define ZC_BUILTIN_COMMAND_COUNT ((int)(sizeof zc_builtin_commands / sizeof zc_builtin_commands[0]))

typedef struct {
    char names[ZC_BUILTIN_MAX_ENV][ZC_BUILTIN_NAME_LIMIT];
    char values[ZC_BUILTIN_MAX_ENV][ZC_BUILTIN_VALUE_LIMIT + 1];
    int count;
} builtin_env_table;

typedef struct {
    int code;
    char message[ZC_BUILTIN_MESSAGE_LIMIT];
    char executable[PATH_MAX];
    env_list environment;
    char **arguments;
    int argument_count;
} builtin_result;

static void builtin_result_free(builtin_result *result) {
    if (!result) return;
    free(result->arguments);
    result->arguments = NULL;
    result->argument_count = 0;
    env_list_free(&result->environment);
}

/** 命令名的规矩：^[a-z0-9][a-z0-9-]*$（不含 /、.、..），且长度放得进名字缓冲。 */
static int builtin_command_name_ok(const char *name) {
    if (!name || !name[0] || strlen(name) >= ZC_BUILTIN_NAME_LIMIT) return 0;
    unsigned char first = (unsigned char)name[0];
    if (!((first >= 'a' && first <= 'z') || (first >= '0' && first <= '9'))) return 0;
    for (const char *cursor = name + 1; *cursor; cursor++) {
        unsigned char c = (unsigned char)*cursor;
        if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return 0;
    }
    return 1;
}

/** 是不是第一批放行的十个之一。 */
static int builtin_command_allowed(const char *name) {
    if (!name) return 0;
    for (int i = 0; i < ZC_BUILTIN_COMMAND_COUNT; i++) {
        if (strcmp(name, zc_builtin_commands[i]) == 0) return 1;
    }
    return 0;
}

static void builtin_describe_whitelist(char *out, size_t capacity) {
    if (!out || capacity == 0) return;
    out[0] = 0;
    for (int i = 0; i < ZC_BUILTIN_COMMAND_COUNT; i++) {
        if (i > 0) cc_append(out, capacity, "、");
        cc_append(out, capacity, zc_builtin_commands[i]);
    }
}

/** 规则表 env 里的危险变量名（和 engine/cli/builtin-tools.mjs 的 isForbiddenBuiltinEnvName 同一组）。 */
static int builtin_env_name_forbidden(const char *name) {
    if (!name || !name[0]) return 1;
    static const char *const exact[] = {
        "GCONV_PATH", "LOCPATH", "NLSPATH", "HOSTALIASES", "GLIBC_TUNABLES",
        "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "BASH_ENV", "ENV",
    };
    for (size_t i = 0; i < sizeof exact / sizeof exact[0]; i++) {
        if (strcmp(name, exact[i]) == 0) return 1;
    }
    static const char *const prefixes[] = {"LD_", "ZC_", "ZCODE_GUARD_", "PYTHON", "PIP_", "SSL_CERT_"};
    for (size_t i = 0; i < sizeof prefixes / sizeof prefixes[0]; i++) {
        if (strncmp(name, prefixes[i], strlen(prefixes[i])) == 0) return 1;
    }
    return 0;
}

static int builtin_env_name_ok(const char *name) {
    if (!name || !name[0] || strlen(name) >= ZC_BUILTIN_NAME_LIMIT) return 0;
    unsigned char first = (unsigned char)name[0];
    if (!((first >= 'A' && first <= 'Z') || (first >= 'a' && first <= 'z') || first == '_')) return 0;
    for (const char *cursor = name + 1; *cursor; cursor++) {
        unsigned char c = (unsigned char)*cursor;
        if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_')) return 0;
    }
    return 1;
}

/**
 * 严格解一个 JSON 字符串（从 [*cursor_io] 的引号开始，解完把游标移到收尾引号后面）。
 * 拒绝控制字符、不认识的转义、解出来是控制字符的转义，以及超过 [capacity]（含结尾 0）的串。
 */
static int builtin_json_string(const char **cursor_io, const char *end, char *out, size_t capacity) {
    if (!cursor_io || !out || capacity == 0) return 0;
    const char *cursor = *cursor_io;
    if (cursor >= end || *cursor != '"') return 0;
    cursor++;
    size_t used = 0;
    while (cursor < end && *cursor != '"') {
        unsigned char byte = (unsigned char)*cursor++;
        if (byte < 0x20) return 0;
        if (byte == '\\') {
            if (cursor >= end) return 0;
            char escaped = *cursor++;
            switch (escaped) {
                case '"': byte = '"'; break;
                case '\\': byte = '\\'; break;
                case '/': byte = '/'; break;
                case 'b': byte = '\b'; break;
                case 'f': byte = '\f'; break;
                case 'n': byte = '\n'; break;
                case 'r': byte = '\r'; break;
                case 't': byte = '\t'; break;
                case 'u': {
                    if (end - cursor < 4) return 0;
                    unsigned value = 0;
                    for (int i = 0; i < 4; i++) {
                        char hex = cursor[i];
                        unsigned digit;
                        if (hex >= '0' && hex <= '9') digit = (unsigned)(hex - '0');
                        else if (hex >= 'a' && hex <= 'f') digit = (unsigned)(hex - 'a' + 10);
                        else if (hex >= 'A' && hex <= 'F') digit = (unsigned)(hex - 'A' + 10);
                        else return 0;
                        value = value * 16 + digit;
                    }
                    cursor += 4;
                    // 控制字符 / 7F 不收；只认 ASCII 可打印（配置值都是 ASCII 路径和参数，非 ASCII 在 JSON 里是原样 UTF-8）。
                    if (value < 0x20 || value >= 0x7f) return 0;
                    byte = (unsigned char)value;
                    break;
                }
                default: return 0;
            }
            if (byte < 0x20 || byte == 0x7f) return 0;
        }
        if (used + 1 >= capacity) return 0;
        out[used++] = (char)byte;
    }
    if (cursor >= end) return 0;
    cursor++;
    out[used] = 0;
    *cursor_io = cursor;
    return 1;
}

/**
 * 解析规则表里的 env 对象（[open, close) 是花括号里面）。最多 32 条、值最多 1024 字节、名字合法且不是危险名。
 * 成功返回 0（[table] 填好）；失败返回 126 并把原因写进 [message]。
 */
static int builtin_parse_env(const char *open, const char *close, builtin_env_table *table,
                             const char *command, char *message, size_t message_capacity) {
    memset(table, 0, sizeof *table);
    const char *cursor = zc_json_skip_space(open, close);
    while (cursor < close) {
        if (*cursor != '"') {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 格式不对。\n", command);
            return 126;
        }
        char name[ZC_BUILTIN_NAME_LIMIT];
        if (!builtin_json_string(&cursor, close, name, sizeof name) || !builtin_env_name_ok(name)) {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 变量名不合规矩。\n", command);
            return 126;
        }
        if (builtin_env_name_forbidden(name)) {
            cc_format(message, message_capacity,
                      "zc-tool：规则文件里「%s」的 builtin 环境里有危险变量名「%s」，拒绝运行。\n", command, name);
            return 126;
        }
        if (table->count >= ZC_BUILTIN_MAX_ENV) {
            cc_format(message, message_capacity,
                      "zc-tool：规则文件里「%s」的 builtin 环境超过 %d 条（超容量），拒绝运行。\n", command, ZC_BUILTIN_MAX_ENV);
            return 126;
        }
        for (int i = 0; i < table->count; i++) {
            if (strcmp(table->names[i], name) == 0) {
                cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin 环境里「%s」重复了。\n", command, name);
                return 126;
            }
        }
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor != ':') {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 格式不对（缺冒号）。\n", command);
            return 126;
        }
        cursor = zc_json_skip_space(cursor + 1, close);
        if (cursor >= close || *cursor != '"') {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 里「%s」的值不是字符串。\n", command, name);
            return 126;
        }
        char value[ZC_BUILTIN_VALUE_LIMIT + 1];
        if (!builtin_json_string(&cursor, close, value, sizeof value) || !value[0]) {
            cc_format(message, message_capacity,
                      "zc-tool：规则文件里「%s」的 builtin env 里「%s」的值不合法（空的、太长或含控制字符）。\n", command, name);
            return 126;
        }
        snprintf(table->names[table->count], sizeof table->names[0], "%s", name);
        snprintf(table->values[table->count], sizeof table->values[0], "%s", value);
        table->count++;
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close) break;
        if (*cursor != ',') {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 格式不对（缺逗号）。\n", command);
            return 126;
        }
        cursor = zc_json_skip_space(cursor + 1, close);
        if (cursor >= close) {
            cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 末尾多了逗号。\n", command);
            return 126;
        }
    }
    if (table->count == 0) {
        cc_format(message, message_capacity, "zc-tool：规则文件里「%s」的 builtin env 是空的（格式不对），拒绝运行。\n", command);
        return 126;
    }
    return 0;
}

/** 绝对路径的干净写法：以 / 开头、没有空段 / . / .. 段、末尾不带 /。 */
static int builtin_path_clean_absolute(const char *path) {
    if (!path || path[0] != '/') return 0;
    const char *segment = path + 1;
    for (const char *cursor = path + 1;; cursor++) {
        if (*cursor != '/' && *cursor != 0) continue;
        size_t length = (size_t)(cursor - segment);
        if (length == 0 || (length == 1 && segment[0] == '.')
            || (length == 2 && segment[0] == '.' && segment[1] == '.')) return 0;
        if (*cursor == 0) return 1;
        segment = cursor + 1;
    }
}

/**
 * 逐级 lstat / realpath 建目录（0700），父级不能是符号链接，最终真实路径必须落回 <app_dir> 下面；
 * 只允许落在 <app_dir>/cache/builtin/<command> 下面（HOME / TMPDIR 绝不能指到 files/home 或 files/cli-home）。
 * 成功返回 1；失败返回 0 并写好 [message]。
 */
static int builtin_ensure_directory(const char *app_dir, const char *command, const char *path,
                                    char *message, size_t message_capacity) {
    if (!builtin_path_clean_absolute(path)) {
        cc_format(message, message_capacity,
                  "zc-tool：builtin「%s」的 HOME / TMPDIR 路径不对（%s）：必须是干净的绝对路径。\n",
                  command, path ? path : "（空）");
        return 0;
    }
    char base[PATH_MAX];
    if (snprintf(base, sizeof base, "%s/cache/builtin/%s", app_dir, command) >= (int)sizeof base) {
        cc_format(message, message_capacity, "zc-tool：builtin「%s」的目录路径太长。\n", command);
        return 0;
    }
    if (!zc_under(path, base)) {
        cc_format(message, message_capacity,
                  "zc-tool：builtin「%s」的 HOME / TMPDIR 只能落在 %s 下面（现在是 %s），拒绝运行。\n",
                  command, base, path);
        return 0;
    }
    size_t app_length = strlen(app_dir);
    if (strncmp(path, app_dir, app_length) != 0 || path[app_length] != '/') {
        cc_format(message, message_capacity, "zc-tool：builtin「%s」的目录不在 App 目录下面（%s）。\n", command, path);
        return 0;
    }
    // App 目录本身可能带着符号链接写法（开发机上 /var → /private/var）；比较真实路径时用它的 realpath。
    char app_real[PATH_MAX];
    if (!realpath(app_dir, app_real) || !zc_is_directory(app_real)) {
        cc_format(message, message_capacity, "zc-tool：builtin「%s」的 App 目录不对（%s）。\n", command, app_dir);
        return 0;
    }
    char current[PATH_MAX];
    if (snprintf(current, sizeof current, "%s", app_dir) >= (int)sizeof current) {
        cc_format(message, message_capacity, "zc-tool：builtin「%s」的目录路径太长。\n", command);
        return 0;
    }
    const char *cursor = path + app_length;
    while (*cursor == '/') cursor++;
    while (*cursor) {
        const char *slash = strchr(cursor, '/');
        size_t piece = slash ? (size_t)(slash - cursor) : strlen(cursor);
        if (piece == 0 || piece >= 256) {
            cc_format(message, message_capacity, "zc-tool：builtin「%s」的目录路径不对（%s）。\n", command, path);
            return 0;
        }
        size_t current_length = strlen(current);
        if (current_length + 1 + piece + 1 > sizeof current) {
            cc_format(message, message_capacity, "zc-tool：builtin「%s」的目录路径太长（%s）。\n", command, path);
            return 0;
        }
        current[current_length] = '/';
        memcpy(current + current_length + 1, cursor, piece);
        current[current_length + 1 + piece] = 0;
        struct stat info;
        int created = 0;
        if (lstat(current, &info) == 0) {
            if (S_ISLNK(info.st_mode)) {
                cc_format(message, message_capacity,
                          "zc-tool：builtin「%s」的目录（%s）是符号链接，拒绝运行。\n", command, current);
                return 0;
            }
            if (!S_ISDIR(info.st_mode)) {
                cc_format(message, message_capacity,
                          "zc-tool：builtin「%s」的目录（%s）不是目录，拒绝运行。\n", command, current);
                return 0;
            }
        } else if (errno == ENOENT) {
            if (mkdir(current, 0700) == 0) created = 1;
            else if (errno != EEXIST) {
                cc_format(message, message_capacity, "zc-tool：建不了 builtin「%s」的目录（%s）：%s。\n",
                          command, current, strerror(errno));
                return 0;
            }
            if (lstat(current, &info) != 0 || S_ISLNK(info.st_mode) || !S_ISDIR(info.st_mode)) {
                cc_format(message, message_capacity,
                          "zc-tool：builtin「%s」的目录（%s）不对（不是普通目录或刚建好就被换成链接）。\n", command, current);
                return 0;
            }
        } else {
            cc_format(message, message_capacity, "zc-tool：看不了 builtin「%s」的目录（%s）：%s。\n",
                      command, current, strerror(errno));
            return 0;
        }
        if (created && chmod(current, 0700) != 0) {
            cc_format(message, message_capacity, "zc-tool：设不了 builtin「%s」的目录权限（%s）：%s。\n",
                      command, current, strerror(errno));
            return 0;
        }
        char resolved[PATH_MAX];
        if (!realpath(current, resolved) || !zc_under(resolved, app_real)) {
            cc_format(message, message_capacity,
                      "zc-tool：builtin「%s」的目录真实路径不在 App 目录下面（%s）。\n", command, current);
            return 0;
        }
        cursor = slash ? slash + 1 : cursor + piece;
    }
    char resolved[PATH_MAX];
    if (!realpath(path, resolved) || !zc_under(resolved, app_real)) {
        cc_format(message, message_capacity, "zc-tool：builtin「%s」的目录不在 App 目录下面（%s）。\n", command, path);
        return 0;
    }
    return 1;
}

static int env_list_has_name(const env_list *list, const char *name, size_t name_length) {
    for (size_t i = 0; i < list->count; i++) {
        const char *entry = list->items[i];
        if (strncmp(entry, name, name_length) == 0 && entry[name_length] == '=') return 1;
    }
    return 0;
}

/**
 * 从零拼 builtin 的环境：固定项 + ZCODE_PROJECT_DIR（只在调用方有值时原样带）+ 规则表里这个命令的 env +
 * 调用方继承白名单（inherit_env）。固定项优先，同名的不重复加；调用方的其它变量一律不带。
 * 成功返回 1；内存不够返回 0（[out] 已清空）。
 */
static int builtin_environment(const char *app_dir, const char *engine_dir, const char *native_dir,
                               const char *rules_path, const builtin_env_table *table,
                               char *const caller[], env_list *out) {
    memset(out, 0, sizeof *out);
    if (!env_list_add_path(out, "LD_PRELOAD", native_dir, "/libzcguard.so", NULL)
        || !env_list_add(out, "ZCODE_GUARD_RULES", rules_path)
        || !env_list_add(out, "ZCODE_P26_APP_DIR", app_dir)
        || !env_list_add(out, "ZCODE_ENGINE_DIR", engine_dir)
        || !env_list_add(out, "ZCODE_NATIVE_DIR", native_dir)) {
        env_list_free(out);
        return 0;
    }
    for (size_t i = 0; caller && caller[i]; i++) {
        if (strncmp(caller[i], "ZCODE_PROJECT_DIR=", 18) != 0) continue;
        const char *value = caller[i] + 18;
        if (!value[0]) continue;
        if (!env_list_has_name(out, "ZCODE_PROJECT_DIR", 17)) {
            if (!env_list_push(out, caller[i], strlen(caller[i]))) {
                env_list_free(out);
                return 0;
            }
        }
        break;
    }
    for (int i = 0; i < table->count; i++) {
        const char *name = table->names[i];
        // ZCODE_PROJECT_DIR 只认调用方；其它和固定项同名的也以固定项为准（比如 git 表里的 ZCODE_ENGINE_DIR）。
        if (strcmp(name, "ZCODE_PROJECT_DIR") == 0) continue;
        if (env_list_has_name(out, name, strlen(name))) continue;
        if (!env_list_add(out, name, table->values[i])) {
            env_list_free(out);
            return 0;
        }
    }
    for (size_t i = 0; caller && caller[i]; i++) {
        const char *entry = caller[i];
        if (!inherit_env(entry)) continue;
        const char *equal = strchr(entry, '=');
        if (!equal) continue;
        size_t length = (size_t)(equal - entry);
        if (length == 17 && strncmp(entry, "ZCODE_PROJECT_DIR", 17) == 0) continue;
        if (env_list_has_name(out, entry, length)) continue;
        if (!env_list_push(out, entry, strlen(entry))) {
            env_list_free(out);
            return 0;
        }
    }
    return 1;
}

/**
 * builtin 的“计划”阶段：从 App 目录 / 规则文件 / 文件系统把目标程序、规则 env、HOME/TMPDIR、完整环境和 argv
 * 算出来（除了建 HOME/TMPDIR 目录不碰文件）。返回 0 表示可以 execve（[result] 填好）；否则返回退出码并填好
 * [result].message。调用方负责 builtin_result_free。
 */
static int builtin_plan(const char *app_dir, const char *native_dir, int argc, char **argv, builtin_result *result) {
    memset(result, 0, sizeof *result);
    if (!argc || !argv || !argv[0]) {
        cc_format(result->message, sizeof result->message, "用法：zc-tool builtin <命令> [参数…]\n");
        result->code = 125;
        return 125;
    }
    const char *command = argv[0];
    char whitelist[512];
    builtin_describe_whitelist(whitelist, sizeof whitelist);
    if (!builtin_command_name_ok(command) || !builtin_command_allowed(command)) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：「%s」不在 builtin 白名单（现在放行的是：%s）。\n", command, whitelist);
        result->code = 126;
        return 126;
    }
    char *rules_text = NULL;
    int code = 0;
    if (!app_dir || !app_dir[0]) {
        cc_format(result->message, sizeof result->message, "zc-tool：找不到这个 App 的数据目录。\n");
        code = 126;
        goto finish;
    }
    if (!native_dir || !native_dir[0]) {
        cc_format(result->message, sizeof result->message, "zc-tool：认不出安装库目录（ZCODE_NATIVE_DIR）。\n");
        code = 126;
        goto finish;
    }
    char target[PATH_MAX];
    if (snprintf(target, sizeof target, "%s/files/bin/%s", app_dir, command) >= (int)sizeof target) {
        cc_format(result->message, sizeof result->message, "zc-tool：路径太长（%s/files/bin/%s）。\n", app_dir, command);
        code = 126;
        goto finish;
    }
    struct stat target_info;
    if (stat(target, &target_info) != 0 || !S_ISREG(target_info.st_mode) || access(target, X_OK) != 0) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：内置命令「%s」的程序不在或不能执行（%s），不运行。\n", command, target);
        code = 127;
        goto finish;
    }
    char rules_path[PATH_MAX];
    if (snprintf(rules_path, sizeof rules_path, "%s/files/run/guard-rules.json", app_dir) >= (int)sizeof rules_path) {
        cc_format(result->message, sizeof result->message, "zc-tool：路径太长（%s/files/run/guard-rules.json）。\n", app_dir);
        code = 126;
        goto finish;
    }
    read_out_of_memory = 0;
    rules_text = read_whole_file(rules_path);
    if (!rules_text) {
        if (read_out_of_memory) {
            cc_format(result->message, sizeof result->message, "zc-tool：内存不够\n");
            code = 71;
        } else {
            cc_format(result->message, sizeof result->message,
                      "zc-tool：护栏的规则文件还没写出来（%s）。没有它内置命令不带护栏，所以不运行。等引擎启动完再试。\n",
                      rules_path);
            code = 127;
        }
        goto finish;
    }
    char glibc_dir[PATH_MAX], engine_dir[PATH_MAX];
    const char *why = "";
    if (!resolve_cli_policy(rules_text, app_dir, glibc_dir, sizeof glibc_dir, engine_dir, sizeof engine_dir, &why)) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：护栏的规则文件里没有可用的 cliPolicy.glibcDir（%s；%s），不运行。\n", why, rules_path);
        code = 126;
        goto finish;
    }
    const char *policy_open = NULL, *policy_close = NULL;
    if (!zc_cli_policy(rules_text, &policy_open, &policy_close)) {
        cc_format(result->message, sizeof result->message, "zc-tool：规则文件里没有 cliPolicy（%s），不运行。\n", rules_path);
        code = 126;
        goto finish;
    }
    const char *builtin_value = zc_json_key(policy_open, policy_close, "builtin");
    const char *builtin_open = NULL, *builtin_close = NULL;
    if (!builtin_value || !zc_json_object(builtin_value, policy_close, &builtin_open, &builtin_close)) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：规则文件里没有 cliPolicy.builtin（%s）；这个引擎版本还不支持 builtin，或者规则文件不完整。\n",
                  rules_path);
        code = 126;
        goto finish;
    }
    const char *entry_value = zc_json_key(builtin_open, builtin_close, command);
    const char *entry_open = NULL, *entry_close = NULL;
    if (!entry_value || !zc_json_object(entry_value, builtin_close, &entry_open, &entry_close)) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：规则文件里没有「%s」的 builtin 条目（%s），不运行。\n", command, rules_path);
        code = 126;
        goto finish;
    }
    const char *env_value = zc_json_key(entry_open, entry_close, "env");
    const char *env_open = NULL, *env_close = NULL;
    if (!env_value || !zc_json_object(env_value, entry_close, &env_open, &env_close)) {
        cc_format(result->message, sizeof result->message,
                  "zc-tool：规则文件里「%s」的 builtin 条目缺 env 表（%s），不运行。\n", command, rules_path);
        code = 126;
        goto finish;
    }
    builtin_env_table table;
    code = builtin_parse_env(env_open, env_close, &table, command, result->message, sizeof result->message);
    if (code != 0) goto finish;
    for (int i = 0; i < table.count; i++) {
        if (strcmp(table.names[i], "HOME") != 0 && strcmp(table.names[i], "TMPDIR") != 0) continue;
        if (!builtin_ensure_directory(app_dir, command, table.values[i], result->message, sizeof result->message)) {
            code = 126;
            goto finish;
        }
    }
    if (!builtin_environment(app_dir, engine_dir, native_dir, rules_path, &table, environ, &result->environment)) {
        cc_format(result->message, sizeof result->message, "zc-tool：内存不够\n");
        code = 71;
        goto finish;
    }
    result->arguments = calloc((size_t)argc + 1, sizeof(char *));
    if (!result->arguments) {
        cc_format(result->message, sizeof result->message, "zc-tool：内存不够\n");
        code = 71;
        goto finish;
    }
    for (int i = 0; i < argc; i++) result->arguments[i] = argv[i];
    result->arguments[argc] = NULL;
    result->argument_count = argc;
    // argv[0] 就是命令名（没有斜杠，basename 就是命令名；git 按名字办事）。rules_text 用完就放。
    snprintf(result->executable, sizeof result->executable, "%s", target);
    code = 0;
finish:
    free(rules_text);
    result->code = code;
    if (code != 0) {
        env_list_free(&result->environment);
        free(result->arguments);
        result->arguments = NULL;
        result->argument_count = 0;
        result->executable[0] = 0;
    }
    return code;
}

static int builtin_main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "用法：zc-tool builtin <命令> [参数…]\n");
        return 125;
    }
    const char *command = argv[2];
    if (!builtin_command_name_ok(command) || !builtin_command_allowed(command)) {
        char whitelist[512];
        builtin_describe_whitelist(whitelist, sizeof whitelist);
        fprintf(stderr, "zc-tool：「%s」不在 builtin 白名单（现在放行的是：%s）。\n", command ? command : "", whitelist);
        return 126;
    }
    char self[PATH_MAX] = "", self_real[PATH_MAX];
    if (!own_path(self, sizeof self) || !realpath(self, self_real)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self[0] ? self : "读不到 /proc/self/exe");
        return 126;
    }
    char package[256];
    if (!app_package_from_self(self_real, package, sizeof package)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self_real);
        return 126;
    }
    char native_dir[PATH_MAX];
    if (!parent_dir(self_real, native_dir, sizeof native_dir)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self_real);
        return 126;
    }
    char app_dir[PATH_MAX];
    if (!find_app_dir(package, getenv("ZCODE_P26_APP_DIR"), app_dir, sizeof app_dir)) {
        fprintf(stderr, "zc-tool：找不到这个 App 的数据目录（包名 %s）\n", package);
        return 126;
    }
    builtin_result result;
    int code = builtin_plan(app_dir, native_dir, argc - 2, argv + 2, &result);
    if (code != 0) {
        if (result.message[0]) fputs(result.message, stderr);
        builtin_result_free(&result);
        return code;
    }
    // 直接 execve 目标程序：不 fork、不 chdir、不改 stdio；PID 不变（cli_run 的超时 / 看门狗 / 进程组都还成立）。
    execve(result.executable, result.arguments, result.environment.items);
    int saved = errno;
    fprintf(stderr, "zc-tool：起不了内置命令「%s」（%s）：%s\n", command, result.executable, strerror(saved));
    builtin_result_free(&result);
    return 126;
}

/* ── 借别的工具启动的工具（清单字段 launch，1.7.4）：短写法补参 ─────────────
 * 规则文件里 cliPolicy.runtimeLaunch.<工具名>（engine/guard-rules.cjs 从清单算出，和 jdk-launch.mjs /
 * runtime-launch.mjs 同一份定义）：
 *   { jvm: [...], classpath: "...", main: "...", defaults: [[名字, 值], ...], locale: "C.UTF-8" }
 * Java 模式（SQLLine）：jvm 是 JVM 通用参数 + launch.jvm，classpath 非空，main 是主类名。
 * Python 模式（OCR / LaTeX 借外置 Python）：沿用这些字段——jvm 只装清单 launch.args，classpath 是空串（或缺失），
 * main 是入口脚本的绝对路径；入口看到 classpath 缺失或空串就不拼 -cp，jvm 数组照原样当通用前缀。
 * cli_run 和 shell 函数已经拼好时参数里带着 main（主类 / 入口脚本）；入口看到 main 就一个字节都不改。
 * 否则按顺序补：jvm（用户参数带了 -Xmx / -Xms / -XX:MaxRAM* 就不补规则里的 -Xmx）→ -cp <classpath>（有才拼）
 * → main → 用户没给（--名字 / --名字=…）的 defaults，最后才是用户参数；同时把 LC_ALL 设成规则里的 locale。
 * 这里只算计划（不 exec、不碰环境），main 和电脑上的纯逻辑测试都调它。 */
#define ZC_RUNTIME_MAX_JVM 32
#define ZC_RUNTIME_MAX_DEFAULTS 16
#define ZC_RUNTIME_MAX_PREFIX (ZC_RUNTIME_MAX_JVM + 3 + ZC_RUNTIME_MAX_DEFAULTS)
#define ZC_RUNTIME_ARG_MAX 1024
#define ZC_RUNTIME_CLASSPATH_MAX 8192
#define ZC_RUNTIME_MAIN_MAX 512
#define ZC_RUNTIME_NAME_MAX 128
#define ZC_RUNTIME_VALUE_MAX 512
#define ZC_RUNTIME_DEFAULT_ARG_MAX 644
#define ZC_RUNTIME_LOCALE_MAX 64

typedef struct {
    int present;                 /* 规则文件里有这个工具的 runtimeLaunch */
    int apply;                   /* 需要入口补参数（用户参数里还没有 main） */
    char jvm[ZC_RUNTIME_MAX_JVM][ZC_RUNTIME_ARG_MAX];
    int jvm_count;
    char classpath[ZC_RUNTIME_CLASSPATH_MAX];
    int has_classpath;
    char main[ZC_RUNTIME_MAIN_MAX];
    char default_names[ZC_RUNTIME_MAX_DEFAULTS][ZC_RUNTIME_NAME_MAX];
    char default_values[ZC_RUNTIME_MAX_DEFAULTS][ZC_RUNTIME_VALUE_MAX];
    char default_args[ZC_RUNTIME_MAX_DEFAULTS][ZC_RUNTIME_DEFAULT_ARG_MAX];
    int default_count;
    char locale[ZC_RUNTIME_LOCALE_MAX];
    const char *prefix[ZC_RUNTIME_MAX_PREFIX];
    int prefix_count;
} runtime_launch_info;

/** 从一个 JSON 字符串开头解出内容，返回它后面的位置（失败 NULL）。 */
static const char *runtime_json_string_at(const char *cursor, const char *end, char *out, size_t capacity) {
    if (!cursor || cursor >= end || *cursor != '"') return NULL;
    if (!zc_json_string(cursor, end, out, capacity)) return NULL;
    return cc_json_after_string(cursor, end);
}

/** 用户参数里带没带堆参数（-Xmx / -Xms / -XX:MaxRAM 开头）：带了就不补规则里的 -Xmx。 */
static int runtime_user_has_heap(char *const user_args[], int count) {
    for (int i = 0; i < count; i++) {
        const char *arg = user_args[i];
        if (!arg) continue;
        if (strncmp(arg, "-Xmx", 4) == 0 || strncmp(arg, "-Xms", 4) == 0 || strncmp(arg, "-XX:MaxRAM", 10) == 0) return 1;
    }
    return 0;
}

/** 用户参数里有没有 --名字 或者以 --名字= 开头的项；有就不补这一项默认参数。 */
static int runtime_user_has_option(const char *name, char *const user_args[], int count) {
    char flag[ZC_RUNTIME_NAME_MAX + 4];
    int length = snprintf(flag, sizeof flag, "--%s", name);
    if (length <= 0 || (size_t)length >= sizeof flag) return 0;
    for (int i = 0; i < count; i++) {
        const char *arg = user_args[i];
        if (!arg) continue;
        if (strcmp(arg, flag) == 0) return 1;
        if (strncmp(arg, flag, (size_t)length) == 0 && arg[length] == '=') return 1;
    }
    return 0;
}

/** App 数据目录的两种写法归一到 /data/data/<包名>（和 guard.c 的 canonical_alias 同一规矩；只认确定的别名）。 */
static int runtime_alias_normalize(const char *path, char *out, size_t capacity) {
    if (!path || !out || capacity == 0) return 0;
    static const char from[] = "/data/user/0";
    size_t from_length = sizeof from - 1;
    if (strncmp(path, from, from_length) == 0 && (path[from_length] == '/' || path[from_length] == 0)) {
        int written = snprintf(out, capacity, "/data/data%s", path + from_length);
        return written > 0 && (size_t)written < capacity;
    }
    int written = snprintf(out, capacity, "%s", path);
    return written > 0 && (size_t)written < capacity;
}

/** App 数据目录写法里去掉 /data/data/<包名>/ 或 /data/user/<号>/<包名>/ 前缀，返回工具目录后面的相对部分。 */
static const char *runtime_after_package(const char *path) {
    if (!path) return NULL;
    static const char data[] = "/data/data/";
    size_t data_length = sizeof data - 1;
    if (strncmp(path, data, data_length) == 0) {
        const char *package = path + data_length;
        const char *slash = strchr(package, '/');
        return slash && slash[1] ? slash + 1 : NULL;
    }
    static const char user[] = "/data/user/";
    size_t user_length = sizeof user - 1;
    if (strncmp(path, user, user_length) == 0) {
        const char *cursor = path + user_length;
        if (*cursor < '0' || *cursor > '9') return NULL;
        while (*cursor >= '0' && *cursor <= '9') cursor++;
        if (*cursor != '/') return NULL;
        cursor++;
        const char *slash = strchr(cursor, '/');
        return slash && slash[1] ? slash + 1 : NULL;
    }
    return NULL;
}

/**
 * 用户参数里是不是已经带着规则里的 main（cli_run / shell 函数拼好的整串）：
 *   - main 不是绝对路径（SQLLine 的主类名）：只认逐字相同，行为和以前一样；
 *   - main 是绝对路径（Python 入口脚本）：逐字相同、/data/user/0 与 /data/data 别名归一后相同、
 *     两边 realpath 都成功时真实路径相同，都算已经带着 main；
 *   - 有一边解析不了真实路径、但两边去掉 App 目录前缀后的相对路径完全相同：无法确认是不是同一个脚本，
 *     宁可不补（重复补 main 会把 Python 的参数顺序搞坏）。
 */
static int runtime_main_present(const char *main_path, char *const user_args[], int count) {
    if (!main_path || !main_path[0]) return 0;
    int path_main = main_path[0] == '/';
    char main_alias[PATH_MAX] = "";
    int main_alias_ok = path_main && runtime_alias_normalize(main_path, main_alias, sizeof main_alias);
    const char *main_use = main_alias_ok ? main_alias : main_path;
    char main_real[PATH_MAX] = "";
    int main_real_ok = path_main && realpath(main_use, main_real) != NULL;
    const char *main_relative = runtime_after_package(main_use);
    for (int i = 0; i < count; i++) {
        const char *arg = user_args[i];
        if (!arg) continue;
        if (strcmp(arg, main_path) == 0) return 1;
        if (!path_main || arg[0] != '/') continue;
        char arg_alias[PATH_MAX] = "";
        int arg_alias_ok = runtime_alias_normalize(arg, arg_alias, sizeof arg_alias);
        const char *arg_use = arg_alias_ok ? arg_alias : arg;
        if (strcmp(arg_use, main_use) == 0) return 1;
        int both_real = 0;
        if (main_real_ok) {
            char arg_real[PATH_MAX] = "";
            if (realpath(arg_use, arg_real)) {
                if (strcmp(arg_real, main_real) == 0) return 1;
                both_real = 1;  /* 两边真实路径都解析出来了而且不同：确定不是 main */
            }
        }
        if (!both_real && main_relative) {
            const char *arg_relative = runtime_after_package(arg_use);
            if (arg_relative && strcmp(arg_relative, main_relative) == 0) return 1;
        }
    }
    return 0;
}

/**
 * 读规则文件里的 cliPolicy.runtimeLaunch.<tool> 并算出要补的参数前缀：返回 0 成功（present / apply / prefix 填好）；
 * 规则里的 runtimeLaunch 写法不认识失败关闭，返回 126 并写一行中文原因。规则里没有这一项时 present=0、prefix 为空。
 */
static int runtime_launch_plan(const char *rules_text, const char *tool,
                               char *const user_args[], int user_arg_count,
                               runtime_launch_info *plan, char *message, size_t message_capacity) {
    memset(plan, 0, sizeof *plan);
    if (message && message_capacity) message[0] = 0;
#define RUNTIME_FAIL(...) do { cc_format(message, message_capacity, __VA_ARGS__); return 126; } while (0)
    const char *policy_open = NULL, *policy_close = NULL;
    if (!rules_text || !tool || !zc_cli_policy(rules_text, &policy_open, &policy_close)) return 0;
    const char *table_value = cc_json_member(policy_open, policy_close, "runtimeLaunch");
    if (!table_value) return 0;
    const char *table_open = NULL, *table_close = NULL;
    if (!zc_json_object(table_value, policy_close, &table_open, &table_close)) {
        RUNTIME_FAIL("zc-tool：规则文件里的 cliPolicy.runtimeLaunch 不是对象，不运行。\n");
    }
    const char *entry_value = cc_json_member(table_open, table_close, tool);
    if (!entry_value) return 0;
    const char *entry_open = NULL, *entry_close = NULL;
    if (!zc_json_object(entry_value, table_close, &entry_open, &entry_close)) {
        RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 不是对象，不运行。\n", tool);
    }
    // jvm：字符串数组（可以为空）。
    const char *jvm_value = cc_json_member(entry_open, entry_close, "jvm");
    if (!jvm_value) RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 缺 jvm，不运行。\n", tool);
    const char *cursor = zc_json_skip_space(jvm_value, entry_close);
    if (cursor >= entry_close || *cursor != '[') {
        RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.jvm 不是数组，不运行。\n", tool);
    }
    cursor = zc_json_skip_space(cursor + 1, entry_close);
    if (cursor < entry_close && *cursor == ']') {
        plan->jvm_count = 0;
    } else {
        int count = zc_json_string_array(jvm_value, entry_close, &plan->jvm[0][0], ZC_RUNTIME_ARG_MAX, ZC_RUNTIME_MAX_JVM);
        if (count <= 0) RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.jvm 读不懂（或者太长、太多），不运行。\n", tool);
        plan->jvm_count = count;
    }
    // classpath：可选；Java 模式非空字符串，Python 模式允许缺失或空串（不拼 -cp）。写法不对（不是字符串、太长）失败关闭。
    const char *classpath_value = cc_json_member(entry_open, entry_close, "classpath");
    if (classpath_value) {
        if (!zc_json_string(classpath_value, entry_close, plan->classpath, sizeof plan->classpath)) {
            RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.classpath 读不懂，不运行。\n", tool);
        }
        if (plan->classpath[0]) plan->has_classpath = 1;
    }
    const char *main_value = cc_json_member(entry_open, entry_close, "main");
    if (!main_value || !zc_json_string(main_value, entry_close, plan->main, sizeof plan->main) || !plan->main[0]) {
        RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.main 读不懂，不运行。\n", tool);
    }
    const char *locale_value = cc_json_member(entry_open, entry_close, "locale");
    if (!locale_value || !zc_json_string(locale_value, entry_close, plan->locale, sizeof plan->locale) || !plan->locale[0]) {
        RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.locale 读不懂，不运行。\n", tool);
    }
    // defaults：[[名字, 值], ...]。
    const char *defaults_value = cc_json_member(entry_open, entry_close, "defaults");
    if (!defaults_value) RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 缺 defaults，不运行。\n", tool);
    cursor = zc_json_skip_space(defaults_value, entry_close);
    if (cursor >= entry_close || *cursor != '[') {
        RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 不是数组，不运行。\n", tool);
    }
    cursor = zc_json_skip_space(cursor + 1, entry_close);
    if (cursor < entry_close && *cursor == ']') {
        plan->default_count = 0;
    } else {
        while (cursor < entry_close && *cursor != ']') {
            if (plan->default_count >= ZC_RUNTIME_MAX_DEFAULTS) {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 太多，不运行。\n", tool);
            }
            int at = plan->default_count;
            if (*cursor != '[') RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 里有一项不是 [名字, 值]，不运行。\n", tool);
            cursor = zc_json_skip_space(cursor + 1, entry_close);
            cursor = runtime_json_string_at(cursor, entry_close, plan->default_names[at], sizeof plan->default_names[at]);
            if (!cursor || !plan->default_names[at][0]) {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 名字读不懂，不运行。\n", tool);
            }
            cursor = zc_json_skip_space(cursor, entry_close);
            if (cursor >= entry_close || *cursor != ',') {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 缺值，不运行。\n", tool);
            }
            cursor = zc_json_skip_space(cursor + 1, entry_close);
            cursor = runtime_json_string_at(cursor, entry_close, plan->default_values[at], sizeof plan->default_values[at]);
            if (!cursor || !plan->default_values[at][0]) {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 值读不懂，不运行。\n", tool);
            }
            cursor = zc_json_skip_space(cursor, entry_close);
            if (cursor >= entry_close || *cursor != ']') {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 项没闭合，不运行。\n", tool);
            }
            if (snprintf(plan->default_args[at], sizeof plan->default_args[at], "--%s=%s",
                         plan->default_names[at], plan->default_values[at]) >= (int)sizeof plan->default_args[at]) {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 参数太长，不运行。\n", tool);
            }
            plan->default_count++;
            cursor = zc_json_skip_space(cursor + 1, entry_close);
            if (cursor < entry_close && *cursor == ',') {
                cursor = zc_json_skip_space(cursor + 1, entry_close);
            } else if (cursor >= entry_close || *cursor != ']') {
                RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch.defaults 数组没闭合，不运行。\n", tool);
            }
        }
    }
    plan->present = 1;
    // 用户参数里已经有 main（cli_run / shell 函数拼好了）：一个字节都不改（主类名逐字比；Python 脚本路径认 App 目录两种写法）。
    if (runtime_main_present(plan->main, user_args, user_arg_count)) return 0;
    plan->apply = 1;
    int heap_given = runtime_user_has_heap(user_args, user_arg_count);
    for (int i = 0; i < plan->jvm_count; i++) {
        if (heap_given && strncmp(plan->jvm[i], "-Xmx", 4) == 0) continue;
        if (plan->prefix_count >= ZC_RUNTIME_MAX_PREFIX) {
            RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 参数太多，不运行。\n", tool);
        }
        plan->prefix[plan->prefix_count++] = plan->jvm[i];
    }
    if (plan->has_classpath) {
        if (plan->prefix_count + 2 > ZC_RUNTIME_MAX_PREFIX) {
            RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 参数太多，不运行。\n", tool);
        }
        plan->prefix[plan->prefix_count++] = "-cp";
        plan->prefix[plan->prefix_count++] = plan->classpath;
    }
    if (plan->prefix_count >= ZC_RUNTIME_MAX_PREFIX) {
        RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 参数太多，不运行。\n", tool);
    }
    plan->prefix[plan->prefix_count++] = plan->main;
    for (int i = 0; i < plan->default_count; i++) {
        if (runtime_user_has_option(plan->default_names[i], user_args, user_arg_count)) continue;
        if (plan->prefix_count >= ZC_RUNTIME_MAX_PREFIX) {
            RUNTIME_FAIL("zc-tool：规则文件里「%s」的 runtimeLaunch 参数太多，不运行。\n", tool);
        }
        plan->prefix[plan->prefix_count++] = plan->default_args[i];
    }
#undef RUNTIME_FAIL
    return 0;
}

/** 入口真要补参数时，把规则里的 locale 设成 LC_ALL（用户参数里已有 main 的那两条路一个字节都不改）。 */
static int apply_runtime_launch_env(env_list *environment, const runtime_launch_info *plan) {
    if (!plan || !plan->apply || !plan->locale[0]) return 1;
    return env_list_set(environment, "LC_ALL", plan->locale);
}

/**
 * run 分支的“计划”阶段：工具名、规则里这个工具借用的运行时（runtime）、--program / 注册表入口、
 * 自己的标记文件、程序绝对路径和 access(R_OK) 粗查（不 exec、不碰环境）。
 *
 * 借别的工具当运行时（1.7.4，规则文件里 cliPolicy.tools.<名字>.runtime，SQLLine 借外置 JDK 的 bin/java）：
 *   - 只在 cliPolicy.tools.<名字> 这个对象范围里找 "runtime"；没写（或者规则里没有这个工具）时和以前一个字节不差；
 *   - 写了就必须是规矩的工具名（plain_tool_name：非空、无 /、不是 . / ..、不以 - 开头）并且是别的工具（不能是自己），
 *     不满足 126（规则里的 runtime 不认识）；
 *   - 这时必须给 --program（没给 126，提示写 --program <被借工具里的相对路径>）；
 *   - 先核自己的标记文件 <app>/files/cli/<名字>/<注册表里的 executable>（access(R_OK)）：不在 127（没有装）；
 *   - 程序基准目录从 <app>/files/cli/<名字>/ 换成 <app>/files/cli/<runtime>/；仍然只收相对路径、不能以 / 开头、
 *     不能带 ..（126），access(R_OK) 不存在 127；最终落点仍由启动器的 program_place 再核。
 * 成功返回 0 并把程序绝对路径写进 [program]；失败返回退出码并把一行中文原因写进 [message]。
 */
static int run_plan(const char *app_dir, const char *name, const char *program_given, const char *rules_text,
                    char *program, size_t program_capacity, char *message, size_t message_capacity) {
    if (message && message_capacity) message[0] = 0;
    if (program && program_capacity) program[0] = 0;
    // 5. 工具名。
    if (!plain_tool_name(name)) {
        cc_format(message, message_capacity, "zc-tool：工具名不对（%s）：不能为空、不能带斜杠、不能是 . 或 ..、不能以 - 开头。\n",
                  name ? name : "");
        return 126;
    }
    // 借别的工具当运行时（1.7.4）：规则文件里 tools.<名字>.runtime 是另一个工具的名字。
    char runtime[128] = "";
    const char *tool_open = NULL, *tool_close = NULL;
    if (rules_text && zc_cli_policy_tool(rules_text, name, &tool_open, &tool_close)) {
        const char *runtime_value = zc_json_key(tool_open, tool_close, "runtime");
        if (runtime_value) {
            if (!zc_json_string(runtime_value, tool_close, runtime, sizeof runtime)
                || !plain_tool_name(runtime) || strcmp(runtime, name) == 0) {
                cc_format(message, message_capacity,
                          "zc-tool：规则文件里「%s」的 runtime 不认识（只能是别的工具的名字），不运行。\n", name);
                return 126;
            }
        }
    }
    if (runtime[0] && !program_given) {
        cc_format(message, message_capacity,
                  "zc-tool：「%s」这个工具要借另一个工具启动，请写 --program <被借工具里的相对路径>。\n", name);
        return 126;
    }
    if (program_given && !relative_program_ok(program_given)) {
        cc_format(message, message_capacity, "zc-tool：--program 的路径不对（%s）：必须是相对工具目录的路径，不能以 / 开头、不能带 ..。\n",
                  program_given);
        return 126;
    }
    // 6. 注册表 → executable（kind 不对或者不是相对路径都拒）；--program 优先。
    char registry_path[PATH_MAX];
    if (snprintf(registry_path, sizeof registry_path, "%s/files/cli/registry.json", app_dir) >= (int)sizeof registry_path) {
        cc_format(message, message_capacity, "zc-tool：路径太长（%s/files/cli/registry.json）\n", app_dir);
        return 126;
    }
    read_out_of_memory = 0;
    char *registry_text = read_whole_file(registry_path);
    if (!registry_text && read_out_of_memory) {
        cc_format(message, message_capacity, "zc-tool：内存不够\n");
        return 71;
    }
    char record_executable[PATH_MAX] = "";
    int record_state = registry_text ? registry_record(registry_text, name, record_executable, sizeof record_executable) : 0;
    free(registry_text);
    if (record_state == 0) {
        cc_format(message, message_capacity, "zc-tool：没有装「%s」。请到「设置 → CLI」里点开它的介绍安装。\n", name);
        return 127;
    }
    if (record_state == 2) {
        cc_format(message, message_capacity, "zc-tool：「%s」不是官方 Linux 版（glibc）的程序，跑不了。这一版只支持官方 Linux 版的工具。\n", name);
        return 127;
    }
    if (record_state == 3) {
        cc_format(message, message_capacity, "zc-tool：「%s」的安装记录不完整（入口不对）。请到「设置 → CLI」里删掉再装一次。\n", name);
        return 127;
    }
    // 借运行时的工具：先核自己目录里的标记文件（注册表里的 executable）还在；缺失按「没有装」127。
    if (runtime[0]) {
        char marker[PATH_MAX];
        int marker_length = snprintf(marker, sizeof marker, "%s/files/cli/%s/%s", app_dir, name, record_executable);
        if (marker_length <= 0 || (size_t)marker_length >= sizeof marker) {
            cc_format(message, message_capacity, "zc-tool：路径太长（%s/files/cli/%s/%s）\n", app_dir, name, record_executable);
            return 126;
        }
        if (access(marker, R_OK) != 0) {
            cc_format(message, message_capacity,
                      "zc-tool：没有装「%s」（程序标记文件不见了：%s）。请到「设置 → CLI」里点开它的介绍安装。\n", name, marker);
            return 127;
        }
    }
    const char *relative = program_given ? program_given : record_executable;
    const char *base = runtime[0] ? runtime : name;
    int program_length = snprintf(program, program_capacity, "%s/files/cli/%s/%s", app_dir, base, relative);
    if (program_length <= 0 || (size_t)program_length >= program_capacity) {
        cc_format(message, message_capacity, "zc-tool：路径太长（%s/files/cli/%s/%s）\n", app_dir, base, relative);
        return 126;
    }
    if (access(program, R_OK) != 0) {
        cc_format(message, message_capacity, "zc-tool：「%s」的程序文件不见了（%s）。请到「设置 → CLI」里删掉再装一次。\n", name, program);
        return 127;
    }
    return 0;
}

static int print_usage(void) {
    fprintf(stderr, "用法：zc-tool run [--program <相对工具目录的路径>] <工具名> [参数…]\n");
    fprintf(stderr, "      zc-tool cc <工具名> [选项…] <源文件.c…> -o <相对路径>.so\n");
    fprintf(stderr, "      zc-tool builtin <命令> [参数…]\n");
    return 125;
}

int main(int argc, char **argv) {
    if (argc < 2) return print_usage();
    if (strcmp(argv[1], "cc") == 0) return cc_main(argc, argv);
    if (strcmp(argv[1], "builtin") == 0) return builtin_main(argc, argv);
    if (strcmp(argv[1], "run") != 0) return print_usage();
    int index = 2;
    const char *program_given = NULL;
    if (index < argc && strcmp(argv[index], "--program") == 0) {
        if (index + 1 >= argc) return print_usage();
        program_given = argv[index + 1];
        index += 2;
    }
    if (index >= argc) return print_usage();
    const char *name = argv[index];
    int tool_index = index;

    // 1. 自己是谁：真实路径在安装库目录 .../lib/<abi>/libzctool.so，包名按 ldlaunch 的办法推。
    char self[PATH_MAX] = "", self_real[PATH_MAX];
    if (!own_path(self, sizeof self) || !realpath(self, self_real)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self[0] ? self : "读不到 /proc/self/exe");
        return 126;
    }
    char package[256];
    if (!app_package_from_self(self_real, package, sizeof package)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self_real);
        return 126;
    }
    // 2. nativeDir 就是自己所在的目录；启动器必须在同一个目录里。
    char native_dir[PATH_MAX];
    if (!parent_dir(self_real, native_dir, sizeof native_dir)) {
        fprintf(stderr, "zc-tool：认不出这个 App（我不在安装库目录里：%s）\n", self_real);
        return 126;
    }
    char launcher[PATH_MAX];
    int launcher_length = snprintf(launcher, sizeof launcher, "%s/libzccli.so", native_dir);
    if (launcher_length <= 0 || (size_t)launcher_length >= sizeof launcher || access(launcher, R_OK) != 0) {
        fprintf(stderr, "zc-tool：找不到 CLI 的启动器（%s/libzccli.so）。这一版安装包没带？\n", native_dir);
        return 127;
    }
    // 3. App 数据目录。
    char app_dir[PATH_MAX];
    if (!find_app_dir(package, getenv("ZCODE_P26_APP_DIR"), app_dir, sizeof app_dir)) {
        fprintf(stderr, "zc-tool：找不到这个 App 的数据目录（包名 %s）\n", package);
        return 126;
    }
    // 4. 护栏的规则文件：没写出来 / 读不了 → 127；cliPolicy 两项不对 → 126。
    char rules_path[PATH_MAX];
    if (snprintf(rules_path, sizeof rules_path, "%s/files/run/guard-rules.json", app_dir) >= (int)sizeof rules_path) {
        fprintf(stderr, "zc-tool：路径太长（%s/files/run/guard-rules.json）\n", app_dir);
        return 126;
    }
    read_out_of_memory = 0;
    char *rules_text = read_whole_file(rules_path);
    if (!rules_text) {
        if (read_out_of_memory) {
            fprintf(stderr, "zc-tool：内存不够\n");
            return 71;
        }
        fprintf(stderr, "zc-tool：护栏的规则文件还没写出来（%s）。没有它工具不带护栏，所以不运行。等引擎启动完再试。\n", rules_path);
        return 127;
    }
    char glibc_dir[PATH_MAX], engine_dir[PATH_MAX];
    const char *why = "";
    if (!resolve_cli_policy(rules_text, app_dir, glibc_dir, sizeof glibc_dir, engine_dir, sizeof engine_dir, &why)) {
        fprintf(stderr, "zc-tool：护栏的规则文件里没有可用的 cliPolicy.glibcDir（%s；%s），不运行。\n", why, rules_path);
        free(rules_text);
        return 126;
    }
    // 5–6. 工具名、规则里的运行时（runtime）、注册表、自己的标记文件、程序落点，都交给 run_plan（它要读规则文本）。
    char program[PATH_MAX];
    char run_message[8192] = "";
    int run_code = run_plan(app_dir, name, program_given, rules_text, program, sizeof program, run_message, sizeof run_message);
    if (run_code != 0) {
        free(rules_text);
        if (run_message[0]) fputs(run_message, stderr);
        return run_code;
    }
    // 6.5 借别的工具启动的工具：规则里 cliPolicy.runtimeLaunch.<名字> 给出的补参（短写法才补，cli_run / shell 函数拼好时不改）。
    runtime_launch_info launch;
    char launch_message[8192] = "";
    int launch_code = runtime_launch_plan(rules_text, name, argv + tool_index + 1, argc - (tool_index + 1),
                                          &launch, launch_message, sizeof launch_message);
    free(rules_text);
    if (launch_code != 0) {
        if (launch_message[0]) fputs(launch_message, stderr);
        return launch_code;
    }
    // 7. 环境：从零拼一份最小的；要补参数时按规则把 LC_ALL 设成 JVM 需要的 locale。
    env_list environment;
    if (!tool_environment(app_dir, engine_dir, native_dir, name, environ, &environment)) {
        fprintf(stderr, "zc-tool：内存不够\n");
        return 71;
    }
    if (!apply_runtime_launch_env(&environment, &launch)) {
        fprintf(stderr, "zc-tool：内存不够\n");
        env_list_free(&environment);
        return 71;
    }
    // 8. 转交给启动器（argv[0] 是 libzccli.so，argv[1] 是程序绝对路径，后面是补齐的前置参数和原样的工具参数）。
    size_t tool_arguments = (size_t)(argc - (tool_index + 1));
    char **forwarded = calloc(tool_arguments + (size_t)launch.prefix_count + 3, sizeof(char *));
    if (!forwarded) {
        fprintf(stderr, "zc-tool：内存不够\n");
        env_list_free(&environment);
        return 71;
    }
    forwarded[0] = "libzccli.so";
    forwarded[1] = program;
    size_t at = 2;
    for (int i = 0; i < launch.prefix_count; i++) forwarded[at++] = (char *)launch.prefix[i];
    for (int i = tool_index + 1; i < argc; i++) forwarded[at++] = argv[i];
    forwarded[at] = NULL;
    execve(launcher, forwarded, environment.items);
    int saved = errno;
    fprintf(stderr, "zc-tool：启动 CLI 启动器失败（%s）：%s\n", launcher, strerror(saved));
    free(forwarded);
    env_list_free(&environment);
    return 126;
}

// 源码指纹（build-native.sh 的 --check 靠它核对二进制和源码对不对得上）。
__attribute__((used)) const char zc_native_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
