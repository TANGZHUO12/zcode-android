// GDB 专用文件沙箱的规则解析与路径判定（只被 gdb-sandbox.c 和主机侧测试包含）。
//
// 规则文件由引擎在每次调试会话开始时写到 files/run 下的受保护位置，并通过环境变量
// ZCODE_GDB_SANDBOX_RULES 传路径。格式刻意做成逐行「键=绝对路径」，不引入 JSON 解析器：
//
//   version=1
//   app-dir=/data/user/0/com.tangzhuo.zcode.android
//   allow-read=/.../workspace/project
//   allow-read=/.../target.so
//   allow-read=/.../files/gdb/<版本>
//   allow-read=/data/app/.../lib/arm64
//   allow-read=/system
//   allow-read=/apex
//   allow-exec=/data/app/.../lib/arm64/libzcrun.so
//
// 任何一行不认识、路径不是绝对路径、realpath 失败、或者把 app-dir/秘密目录的祖先放进
// allow-read，整份规则作废（fail-closed）。没有规则文件时同样全部拒绝。
//
// 这里只做纯路径判定，不调用被拦截的 open/fopen，也不依赖 Android 专有 API；所以主机测试
// 可以编译同一份头文件验证规则和前缀边界。
#ifndef ZC_GDB_SANDBOX_POLICY_H
#define ZC_GDB_SANDBOX_POLICY_H

#include <limits.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef PATH_MAX
#define PATH_MAX 4096
#endif

#define ZC_GDB_SANDBOX_MAX_READ 32
#define ZC_GDB_SANDBOX_MAX_EXEC 8
#define ZC_GDB_SANDBOX_MAX_TEXT (64 * 1024)

typedef struct {
    int valid;
    char app_dir[PATH_MAX];
    char read[ZC_GDB_SANDBOX_MAX_READ][PATH_MAX];
    int nread;
    char exec[ZC_GDB_SANDBOX_MAX_EXEC][PATH_MAX];
    int nexec;
} zc_gdb_policy_t;

/** path 是 root 本身或 root 下面的一项（边界按 / 判，不能拿 /tmp/a 配 /tmp/ab）。 */
static int zc_gdb_under(const char *path, const char *root) {
    size_t n;
    if (!path || !root || !root[0]) return 0;
    if (strcmp(root, "/") == 0) return 1;
    n = strlen(root);
    return strncmp(path, root, n) == 0 && (path[n] == 0 || path[n] == '/');
}

static int zc_gdb_path_clean(const char *value) {
    if (!value || value[0] != '/') return 0;
    for (const unsigned char *p = (const unsigned char *)value; *p; p++) {
        if (*p < 0x20 || *p == 0x7f) return 0;
    }
    return 1;
}

/** 规范成 realpath；失败、不是绝对路径、是根目录都算错。 */
static int zc_gdb_canon(const char *value, char out[PATH_MAX]) {
    char resolved[PATH_MAX];
    if (!zc_gdb_path_clean(value)) return 0;
    if (!realpath(value, resolved)) return 0;
    if (strcmp(resolved, "/") == 0) return 0;
    if (snprintf(out, PATH_MAX, "%s", resolved) >= PATH_MAX) return 0;
    return 1;
}

/** 这些位置无论 allow-read 怎么写都必须拒绝：凭据、工具家、其它项目、下载目录。 */
static int zc_gdb_is_secret(const zc_gdb_policy_t *policy, const char *real) {
    static const char *const suffixes[] = {
        "shared_prefs",
        "databases",
        "files/adbw",
        "files/signing",
        "files/certs",
        "files/cli-home",
        "files/run/private",
        "files/vault",
        "files/home/.zcode/projects",
    };
    static const char *const downloads[] = {
        "/storage/emulated/0/Download",
        "/storage/self/primary/Download",
        "/sdcard/Download",
        "/mnt/user/0/emulated/0/Download",
        "/mnt/pass_through/0/emulated/0/Download",
        "/data/media/0/Download",
    };
    if (!policy || !policy->app_dir[0] || !real) return 1;
    for (size_t i = 0; i < sizeof suffixes / sizeof suffixes[0]; i++) {
        char blocked[PATH_MAX];
        if (snprintf(blocked, sizeof blocked, "%s/%s", policy->app_dir, suffixes[i]) >= (int)sizeof blocked) return 1;
        if (zc_gdb_under(real, blocked)) return 1;
    }
    for (size_t i = 0; i < sizeof downloads / sizeof downloads[0]; i++) {
        if (zc_gdb_under(real, downloads[i])) return 1;
    }
    return 0;
}

/** GDB 自己的数据、系统只读目录、工作区和目标可以读；秘密目录和其它地方拒绝。 */
static int zc_gdb_policy_allows_read(const zc_gdb_policy_t *policy, const char *real) {
    if (!policy || !policy->valid || !real || !real[0]) return 0;
    if (strcmp(real, "/dev/null") == 0 || strcmp(real, "/dev/urandom") == 0 || strcmp(real, "/dev/random") == 0) return 1;
    if (zc_gdb_is_secret(policy, real)) return 0;
    // /proc 由 gdb-sandbox.c 按“自己/自己的直接子进程”单独判，不放进普通 allow-read。
    if (zc_gdb_under(real, "/proc")) return 0;
    if (zc_gdb_under(real, "/dev")) return 0;
    for (int i = 0; i < policy->nread; i++) {
        if (zc_gdb_under(real, policy->read[i])) return 1;
    }
    return 0;
}

/** 禁止写文件；只允许 /dev/null（GDB 的 stdout/stderr 已经由引擎接好，不需要写普通文件）。 */
static int zc_gdb_policy_allows_write(const zc_gdb_policy_t *policy, const char *real) {
    if (!policy || !policy->valid || !real) return 0;
    return strcmp(real, "/dev/null") == 0;
}

/** 只允许执行规则里明确列出的那一个目标（通常是 libzcrun.so），不做 PATH 搜索。 */
static int zc_gdb_policy_allows_exec(const zc_gdb_policy_t *policy, const char *real) {
    if (!policy || !policy->valid || !real) return 0;
    if (zc_gdb_is_secret(policy, real)) return 0;
    for (int i = 0; i < policy->nexec; i++) {
        if (strcmp(real, policy->exec[i]) == 0) return 1;
    }
    return 0;
}

/**
 * 走 /proc 的父进程链判断 pid 是不是 root 的后代（最多 32 层）。
 * 回调让主机测试可以传假进程表；gdb-sandbox.c 传真实的 /proc 读取函数。
 * - allow_self=1：pid/线程组等于 root 也算（/proc/self、目标自己）
 * - allow_self=0：只认真正后辈（ptrace 的 attach 目标）
 * 读不到 Tgid/ppid、ppid<=0、自己指向自己、遇到环：一律返回 0。
 */
#define ZC_GDB_MAX_ANCESTOR_DEPTH 32
static int zc_gdb_is_descendant(pid_t pid, pid_t root, int allow_self,
                                pid_t (*tgid_of)(pid_t), int (*ppid_of)(pid_t)) {
    pid_t seen[ZC_GDB_MAX_ANCESTOR_DEPTH + 2];
    int seen_count = 0;
    pid_t current;

    if (pid <= 0 || root <= 0) return 0;
    if (pid == root) return allow_self ? 1 : 0;
    current = pid;
    for (int depth = 0; depth < ZC_GDB_MAX_ANCESTOR_DEPTH; depth++) {
        pid_t tgid = tgid_of ? tgid_of(current) : current;
        int ppid;
        if (tgid <= 0) return 0;
        if (tgid == root) return allow_self ? 1 : 0;
        for (int i = 0; i < seen_count; i++) {
            if (seen[i] == tgid) return 0;
        }
        if (seen_count >= (int)(sizeof seen / sizeof seen[0])) return 0;
        seen[seen_count++] = tgid;
        ppid = ppid_of ? ppid_of(tgid) : -1;
        if (ppid <= 0) return 0;
        if (ppid == root) return 1;
        if (ppid == tgid) return 0;
        for (int i = 0; i < seen_count; i++) {
            if (seen[i] == ppid) return 0;
        }
        current = (pid_t)ppid;
    }
    return 0;
}

/**
 * 从 /proc/<pid>/status 的文本里取 Tgid。必须从行首精确匹配 "Tgid:"，不能 strstr：
 * 进程 comm（Name 行）里出现 "Tgid: 999" 时不能被当成真正的 Tgid。
 * 返回 1 且写入 [out]；找不到、格式不对、非正数、越界都返回 0。
 */
static int zc_gdb_parse_status_tgid(const char *text, pid_t *out) {
    const char *line;
    if (!text || !out) return 0;
    line = text;
    while (*line) {
        const char *end = strchr(line, '\n');
        size_t length = end ? (size_t)(end - line) : strlen(line);
        if (length >= 5 && strncmp(line, "Tgid:", 5) == 0) {
            const char *cursor = line + 5;
            const char *limit = line + length;
            long value = 0;
            while (cursor < limit && (*cursor == ' ' || *cursor == '\t')) cursor++;
            if (cursor >= limit || *cursor < '0' || *cursor > '9') return 0;
            while (cursor < limit && *cursor >= '0' && *cursor <= '9') {
                int digit = *cursor - '0';
                if (value > (INT_MAX - digit) / 10) return 0;
                value = value * 10 + digit;
                cursor++;
            }
            while (cursor < limit && (*cursor == ' ' || *cursor == '\t' || *cursor == '\r')) cursor++;
            if (cursor != limit || value <= 0 || value > INT_MAX) return 0;
            *out = (pid_t)value;
            return 1;
        }
        if (!end) break;
        line = end + 1;
    }
    return 0;
}

static int zc_gdb_policy_add_read(zc_gdb_policy_t *policy, const char *real) {
    for (int i = 0; i < policy->nread; i++) {
        if (strcmp(policy->read[i], real) == 0) return 1;
    }
    if (policy->nread >= ZC_GDB_SANDBOX_MAX_READ) return 0;
    if (snprintf(policy->read[policy->nread], PATH_MAX, "%s", real) >= PATH_MAX) return 0;
    policy->nread++;
    return 1;
}

static int zc_gdb_policy_add_exec(zc_gdb_policy_t *policy, const char *real) {
    for (int i = 0; i < policy->nexec; i++) {
        if (strcmp(policy->exec[i], real) == 0) return 1;
    }
    if (policy->nexec >= ZC_GDB_SANDBOX_MAX_EXEC) return 0;
    if (snprintf(policy->exec[policy->nexec], PATH_MAX, "%s", real) >= PATH_MAX) return 0;
    policy->nexec++;
    return 1;
}

/**
 * 解析规则文本。成功返回 1；格式不对、路径解析不了、范围写到秘密目录/根目录都返回 0，
 * 并且把 [policy] 清成 invalid（调用方必须拒绝一切访问）。
 */
static int zc_gdb_policy_parse(const char *text, size_t length, zc_gdb_policy_t *policy,
                               char *error, size_t error_capacity) {
    char buffer[ZC_GDB_SANDBOX_MAX_TEXT + 1];
    int version_seen = 0;
    int app_seen = 0;
    size_t used = 0;
    const char *cursor;

    if (!policy) return 0;
    memset(policy, 0, sizeof *policy);
    if (!text || length == 0 || length > ZC_GDB_SANDBOX_MAX_TEXT) {
        if (error && error_capacity) snprintf(error, error_capacity, "规则文件为空或过大");
        return 0;
    }
    memcpy(buffer, text, length);
    buffer[length] = 0;
    cursor = buffer;

    while (*cursor || used < length) {
        char *line = (char *)cursor;
        char *newline = strchr(line, '\n');
        char *value;
        char *key;
        char real[PATH_MAX];

        if (!newline && used >= length) break;
        if (newline) {
            *newline = 0;
            cursor = newline + 1;
            used = (size_t)(cursor - buffer);
        } else {
            used = length;
            cursor = line + strlen(line);
        }
        /* trim trailing CR and leading spaces before the key */
        size_t line_length = strlen(line);
        while (line_length > 0 && line[line_length - 1] == '\r') line[--line_length] = 0;
        while (*line == ' ' || *line == '\t') line++;
        if (!*line || *line == '#') continue;

        value = strchr(line, '=');
        if (!value) {
            if (error && error_capacity) snprintf(error, error_capacity, "规则行缺少等号：%s", line);
            return 0;
        }
        *value++ = 0;
        key = line;

        if (strcmp(key, "version") == 0) {
            if (version_seen || strcmp(value, "1") != 0) {
                if (error && error_capacity) snprintf(error, error_capacity, "规则版本不认识");
                return 0;
            }
            version_seen = 1;
            continue;
        }
        if (!version_seen) {
            if (error && error_capacity) snprintf(error, error_capacity, "规则第一项必须是 version=1");
            return 0;
        }
        if (strcmp(key, "app-dir") == 0) {
            if (app_seen || !zc_gdb_canon(value, real)) {
                if (error && error_capacity) snprintf(error, error_capacity, "app-dir 不合法");
                return 0;
            }
            if (zc_gdb_under(real, "/proc") || zc_gdb_under(real, "/dev") ||
                zc_gdb_under(real, "/storage") || zc_gdb_under(real, "/sdcard") ||
                zc_gdb_under(real, "/mnt")) {
                if (error && error_capacity) snprintf(error, error_capacity, "app-dir 落在禁止的根下面");
                return 0;
            }
            snprintf(policy->app_dir, sizeof policy->app_dir, "%s", real);
            app_seen = 1;
            continue;
        }
        if (!app_seen) {
            if (error && error_capacity) snprintf(error, error_capacity, "app-dir 必须在 allow-* 之前");
            return 0;
        }
        if (strcmp(key, "allow-read") == 0) {
            if (!zc_gdb_canon(value, real)) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-read 路径不存在或不合法：%s", value);
                return 0;
            }
            if (zc_gdb_under(real, "/proc") || zc_gdb_under(real, "/dev") ||
                zc_gdb_under(real, "/storage") || zc_gdb_under(real, "/sdcard") ||
                zc_gdb_under(real, "/mnt")) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-read 不准包含 /proc、/dev、下载或外部存储：%s", real);
                return 0;
            }
            // 不允许把 app-dir 或其祖先、秘密目录的祖先放进来：配置写错也必须是 fail-closed。
            if (zc_gdb_under(policy->app_dir, real) || zc_gdb_is_secret(policy, real)) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-read 覆盖了 app-dir/秘密目录：%s", real);
                return 0;
            }
            {
                static const char *const protected_names[] = {
                    "shared_prefs", "databases", "files/adbw", "files/signing", "files/certs",
                    "files/cli-home", "files/run/private", "files/vault", "files/home/.zcode/projects",
                };
                for (size_t i = 0; i < sizeof protected_names / sizeof protected_names[0]; i++) {
                    char protected_path[PATH_MAX];
                    if (snprintf(protected_path, sizeof protected_path, "%s/%s", policy->app_dir, protected_names[i]) >= (int)sizeof protected_path) {
                        if (error && error_capacity) snprintf(error, error_capacity, "规则路径过长");
                        return 0;
                    }
                    if (zc_gdb_under(protected_path, real)) {
                        if (error && error_capacity) snprintf(error, error_capacity, "allow-read 是秘密目录的祖先：%s", real);
                        return 0;
                    }
                }
            }
            if (!zc_gdb_policy_add_read(policy, real)) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-read 条目太多");
                return 0;
            }
            continue;
        }
        if (strcmp(key, "allow-exec") == 0) {
            if (!zc_gdb_canon(value, real)) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-exec 路径不存在或不合法：%s", value);
                return 0;
            }
            if (zc_gdb_is_secret(policy, real) || strcmp(real, "/") == 0) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-exec 不是可执行目标：%s", real);
                return 0;
            }
            if (!zc_gdb_policy_add_exec(policy, real)) {
                if (error && error_capacity) snprintf(error, error_capacity, "allow-exec 条目太多");
                return 0;
            }
            continue;
        }
        if (error && error_capacity) snprintf(error, error_capacity, "不认识的规则键：%s", key);
        return 0;
    }

    if (!version_seen || !app_seen || policy->nread == 0) {
        if (error && error_capacity) snprintf(error, error_capacity, "规则缺少 version/app-dir/allow-read");
        return 0;
    }
    policy->valid = 1;
    return 1;
}

#endif
