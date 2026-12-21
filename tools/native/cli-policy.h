// 外置 CLI 工具的共用小件（1.6.7）：规则文件里 cliPolicy 的读取、工作区校验、项目依赖目录的哈希、多套 glibc 的编号表。
// 被启动器（ldlaunch.c）和护栏（guard.c，两种版本都包含：Android 版和 glibc 版）包含。两边用同一份实现，规矩不会各走各的。
// 都是 static inline：哪个文件没用到的，不报「没用到」。
#ifndef ZC_CLI_POLICY_H
#define ZC_CLI_POLICY_H

#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

/* ── 已知的 glibc 套：编号只有这一张表（启动器和护栏共用这一份；engine/guard-rules.cjs 有一份同样的 JS 列表，
 *    测试钉着两边一样）。加一套/删一套就改这里，目录名和加载器名都按编号拼；2.31 是原来那套（engine/glibc +
 *    libld231.so），不在这张表里（没写 glibc 字段的工具用的就是它）。 ── */
#define ZC_CLI_GLIBC_SET_COUNT ((int)(sizeof zc_cli_glibc_set_ids / sizeof zc_cli_glibc_set_ids[0]))
#define ZC_GLIBC_LOADER_MAX 8
static const char *const zc_cli_glibc_set_ids[] = {"241"};

/** 编号认不认得（表里的才算）。 */
static inline int zc_cli_glibc_set_known(const char *id) {
    if (!id || !id[0]) return 0;
    for (int i = 0; i < ZC_CLI_GLIBC_SET_COUNT; i++) {
        if (strcmp(zc_cli_glibc_set_ids[i], id) == 0) return 1;
    }
    return 0;
}

/** 某一套的目录名（glibc<编号>）；编号不认得返回 0。 */
static inline int zc_cli_glibc_set_dir_name(const char *id, char *out, size_t capacity) {
    if (!zc_cli_glibc_set_known(id)) return 0;
    int length = snprintf(out, capacity, "glibc%s", id);
    return length > 0 && (size_t)length < capacity;
}

/** 某一套的加载器名（libld<编号>.so）；编号不认得返回 0。 */
static inline int zc_cli_glibc_set_loader_name(const char *id, char *out, size_t capacity) {
    if (!zc_cli_glibc_set_known(id)) return 0;
    int length = snprintf(out, capacity, "libld%s.so", id);
    return length > 0 && (size_t)length < capacity;
}

/* ── JSON：按范围找键 ─────────────────────────────────────────────────────
 * 规则文件是引擎用 JSON.stringify 写的一行（没有多余空白）。这里只认「键 : 值」这一种形状，
 * 键名在给定的范围 [begin, end) 里找，所以 cliPolicy 里面的键不会和顶层的同名键混。 */
static inline const char *zc_json_key(const char *begin, const char *end, const char *key) {
    char pattern[96];
    int length = snprintf(pattern, sizeof pattern, "\"%s\"", key);
    if (length <= 0 || (size_t)length >= sizeof pattern) return NULL;
    size_t width = (size_t)length;
    for (const char *cursor = begin; cursor < end; cursor++) {
        if (*cursor != '"' || (size_t)(end - cursor) < width) continue;
        if (memcmp(cursor, pattern, width) != 0) continue;
        const char *after = cursor + width;
        while (after < end && (*after == ' ' || *after == '\t' || *after == '\n' || *after == '\r')) after++;
        if (after < end && *after == ':') return after + 1;
    }
    return NULL;
}

static inline const char *zc_json_skip_space(const char *cursor, const char *end) {
    while (cursor < end && (*cursor == ' ' || *cursor == '\t' || *cursor == '\n' || *cursor == '\r')) cursor++;
    return cursor;
}

/** [value] 是一个对象：给出它花括号里面的范围。 */
static inline int zc_json_object(const char *value, const char *end, const char **open, const char **close) {
    const char *cursor = zc_json_skip_space(value, end);
    if (cursor >= end || *cursor != '{') return 0;
    int depth = 0;
    for (const char *scan = cursor; scan < end; scan++) {
        if (*scan == '{') depth++;
        else if (*scan == '}' && --depth == 0) { *open = cursor + 1; *close = scan; return 1; }
    }
    return 0;
}

/** [value] 是一个字符串：解出来放进 [out]（只认 \n \t \" \\ 这几种转义；路径里不会有别的）。 */
static inline int zc_json_string(const char *value, const char *end, char *out, size_t capacity) {
    const char *cursor = zc_json_skip_space(value, end);
    if (cursor >= end || *cursor != '"') return 0;
    cursor++;
    size_t used = 0;
    while (cursor < end && *cursor != '"') {
        char piece = *cursor++;
        if (piece == '\\' && cursor < end) {
            piece = *cursor++;
            if (piece == 'n') piece = '\n';
            else if (piece == 't') piece = '\t';
        }
        if (used + 1 >= capacity) return 0;
        out[used++] = piece;
    }
    if (cursor >= end) return 0;
    out[used] = 0;
    return 1;
}

static inline int zc_json_long(const char *value, const char *end, long *out) {
    const char *cursor = zc_json_skip_space(value, end);
    if (cursor >= end) return 0;
    char *stop = NULL;
    long number = strtol(cursor, &stop, 10);
    if (stop == cursor || stop > end) return 0;
    *out = number;
    return 1;
}

/**
 * [value] 是一个字符串数组：每一项解进 [items]（每项 [width] 字节），返回解出来的项数。
 * 不是数组、没闭合、或者项数超过 [capacity]（宁可当它没有），都返回 0。
 */
static inline int zc_json_string_array(const char *value, const char *end, char *items, size_t width, int capacity) {
    const char *cursor = zc_json_skip_space(value, end);
    if (cursor >= end || *cursor != '[') return 0;
    cursor++;
    int count = 0;
    for (;;) {
        cursor = zc_json_skip_space(cursor, end);
        if (cursor >= end) return 0;
        if (*cursor == ']') return count;
        if (*cursor != '"' || count >= capacity) return 0;
        const char *scan = cursor + 1;
        while (scan < end && *scan != '"') {
            if (*scan == '\\' && scan + 1 < end) scan++;
            scan++;
        }
        if (scan >= end || !zc_json_string(cursor, end, items + (size_t)count * width, width)) return 0;
        count++;
        cursor = zc_json_skip_space(scan + 1, end);
        if (cursor < end && *cursor == ',') cursor++;
        else if (cursor >= end || *cursor != ']') return 0;
    }
}

/**
 * [value] 是一个对象：把每个键解进 [keys]（每项 [width] 字节），返回键数；不是对象、格式不对或者键数超过
 * [capacity] 返回 -1。只用来拿工具 redirect 的路径前缀（值是不是合法由启动器/护栏另外核；这里只要键）。
 */
static inline int zc_json_object_keys(const char *value, const char *end, char keys[][PATH_MAX], int capacity) {
    const char *open = NULL, *close = NULL;
    if (!zc_json_object(value, end, &open, &close)) return -1;
    int count = 0;
    const char *cursor = open;
    for (;;) {
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor == '}') return count;
        if (*cursor == ',') { cursor++; continue; }
        if (*cursor != '"' || count >= capacity) return -1;
        const char *key_start = cursor;
        const char *scan = cursor + 1;
        while (scan < close && *scan != '"') {
            if (*scan == '\\' && scan + 1 < close) scan++;
            scan++;
        }
        if (scan >= close || !zc_json_string(key_start, close, keys[count], PATH_MAX)) return -1;
        count++;
        cursor = zc_json_skip_space(scan + 1, close);
        if (cursor >= close || *cursor != ':') return -1;
        cursor = zc_json_skip_space(cursor + 1, close);
        if (cursor >= close || *cursor != '"') return -1;
        scan = cursor + 1;
        while (scan < close && *scan != '"') {
            if (*scan == '\\' && scan + 1 < close) scan++;
            scan++;
        }
        if (scan >= close) return -1;
        cursor = scan + 1;
    }
}

/** 规则文件里 cliPolicy.tools.<工具名> 这个对象的范围；没有这个工具就返回 0。 */
static inline int zc_cli_policy_tool(const char *json, const char *tool, const char **open, const char **close) {
    const char *end = json + strlen(json);
    const char *policy = zc_json_key(json, end, "cliPolicy");
    const char *policy_open, *policy_close;
    if (!policy || !zc_json_object(policy, end, &policy_open, &policy_close)) return 0;
    const char *tools = zc_json_key(policy_open, policy_close, "tools");
    const char *tools_open, *tools_close;
    if (!tools || !zc_json_object(tools, policy_close, &tools_open, &tools_close)) return 0;
    const char *entry = zc_json_key(tools_open, tools_close, tool);
    return entry && zc_json_object(entry, tools_close, open, close);
}

/**
 * 这个工具启动前要预留多少内存（kB）：规则里给了 memoryPercent 就按设备总内存的百分比算（1.6.8，Rust），否则按固定的 memoryMb。
 * 两样都读不到、或者数值不合法，返回 -1（调用方按「规则不对，不运行」处理）。[total_kb] 是设备总内存（读不到时传 0）。
 */
static inline long zc_cli_reserve_kb(const char *tool_open, const char *tool_close, long total_kb) {
    long percent = 0;
    const char *value = zc_json_key(tool_open, tool_close, "memoryPercent");
    if (value && zc_json_long(value, tool_close, &percent) && percent >= 0 && percent <= 100) {
        return total_kb > 0 ? total_kb / 100 * percent : 0;
    }
    long memory_mb = 0;
    value = zc_json_key(tool_open, tool_close, "memoryMb");
    if (value && zc_json_long(value, tool_close, &memory_mb) && memory_mb >= 0 && memory_mb <= 65536) return memory_mb * 1024;
    return -1;
}

/** 规则文件里 cliPolicy 的范围；没有 cliPolicy（1.6.6 的旧规则）就返回 0。 */
static inline int zc_cli_policy(const char *json, const char **open, const char **close) {
    const char *end = json + strlen(json);
    const char *policy = zc_json_key(json, end, "cliPolicy");
    return policy && zc_json_object(policy, end, open, close);
}

/* ── SHA-256（只用来算项目依赖目录的名字，和 zc_project_cache 同一个算法） ── */

typedef struct { uint32_t state[8]; uint64_t length; } zc_sha256;

static inline uint32_t zc_sha256_rotr(uint32_t value, int bits) { return (value >> bits) | (value << (32 - bits)); }

static inline void zc_sha256_block(zc_sha256 *context, const unsigned char *block) {
    static const uint32_t K[64] = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
    };
    uint32_t w[64];
    for (int i = 0; i < 16; i++) w[i] = ((uint32_t)block[i * 4] << 24) | ((uint32_t)block[i * 4 + 1] << 16) | ((uint32_t)block[i * 4 + 2] << 8) | block[i * 4 + 3];
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = zc_sha256_rotr(w[i - 15], 7) ^ zc_sha256_rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = zc_sha256_rotr(w[i - 2], 17) ^ zc_sha256_rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = context->state[0], b = context->state[1], c = context->state[2], d = context->state[3];
    uint32_t e = context->state[4], f = context->state[5], g = context->state[6], h = context->state[7];
    for (int i = 0; i < 64; i++) {
        uint32_t s1 = zc_sha256_rotr(e, 6) ^ zc_sha256_rotr(e, 11) ^ zc_sha256_rotr(e, 25);
        uint32_t ch = (e & f) ^ (~e & g);
        uint32_t t1 = h + s1 + ch + K[i] + w[i];
        uint32_t s0 = zc_sha256_rotr(a, 2) ^ zc_sha256_rotr(a, 13) ^ zc_sha256_rotr(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = s0 + maj;
        h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    context->state[0] += a; context->state[1] += b; context->state[2] += c; context->state[3] += d;
    context->state[4] += e; context->state[5] += f; context->state[6] += g; context->state[7] += h;
}

/** [text] 的 sha256 的前 16 位十六进制（65 字节的 [out] 放完整的 64 位）。 */
static inline void zc_sha256_hex(const char *text, char *out) {
    zc_sha256 context;
    context.state[0] = 0x6a09e667u; context.state[1] = 0xbb67ae85u; context.state[2] = 0x3c6ef372u; context.state[3] = 0xa54ff53au;
    context.state[4] = 0x510e527fu; context.state[5] = 0x9b05688cu; context.state[6] = 0x1f83d9abu; context.state[7] = 0x5be0cd19u;
    size_t length = strlen(text);
    context.length = (uint64_t)length * 8;
    const unsigned char *data = (const unsigned char *)text;
    size_t offset = 0;
    while (length - offset >= 64) { zc_sha256_block(&context, data + offset); offset += 64; }
    unsigned char tail[128];
    size_t rest = length - offset;
    memcpy(tail, data + offset, rest);
    tail[rest++] = 0x80;
    size_t total = rest + 8 <= 64 ? 64 : 128;
    memset(tail + rest, 0, total - rest - 8);
    for (int i = 0; i < 8; i++) tail[total - 1 - i] = (unsigned char)(context.length >> (8 * i));
    zc_sha256_block(&context, tail);
    if (total == 128) zc_sha256_block(&context, tail + 64);
    static const char digits[] = "0123456789abcdef";
    for (int i = 0; i < 8; i++) {
        uint32_t word = context.state[i];
        for (int k = 0; k < 4; k++) {
            unsigned char byte = (unsigned char)(word >> (24 - 8 * k));
            out[i * 8 + k * 2] = digits[byte >> 4];
            out[i * 8 + k * 2 + 1] = digits[byte & 15];
        }
    }
    out[64] = 0;
}

static inline void zc_sha256_hex16(const char *text, char *out) {
    char full[65];
    zc_sha256_hex(text, full);
    memcpy(out, full, 16);
    out[16] = 0;
}

/* ── 工作区 ─────────────────────────────────────────────────────────────── */

/** [path] 是不是一个已经存在的目录。 */
static inline int zc_is_directory(const char *path) {
    struct stat info;
    return path && path[0] && stat(path, &info) == 0 && S_ISDIR(info.st_mode);
}

/**
 * [raw] 是不是一个合法的工作区：是 [workspace_root] 下面正好一层的目录（按解析后的真实路径算）。
 * 合法时把真实路径放进 [real]。[resolve] 把一条路径解析成真实路径（成功返回非 0）：
 * 启动器传 realpath，护栏传它自己那个「和内核一个语义」的解析（resolve_real）。
 * 不合法的情况：空的、不存在、不是目录、是 workspace_root 自己或更深的、带 `..`、经符号链接指到别处。
 */
static inline int zc_workspace_real(const char *raw, const char *workspace_root, char *real, size_t capacity,
                                    int (*resolve)(const char *, char *, size_t)) {
    if (!raw || !raw[0] || !workspace_root || !workspace_root[0]) return 0;
    char resolved[PATH_MAX];
    if (!resolve(raw, resolved, sizeof resolved) || !zc_is_directory(resolved)) return 0;
    size_t root = strlen(workspace_root);
    while (root > 1 && workspace_root[root - 1] == '/') root--;
    if (strncmp(resolved, workspace_root, root) != 0 || resolved[root] != '/') return 0;
    const char *leaf = resolved + root + 1;
    if (!leaf[0] || strchr(leaf, '/') || strcmp(leaf, ".") == 0 || strcmp(leaf, "..") == 0) return 0;
    int length = snprintf(real, capacity, "%s", resolved);
    return length > 0 && (size_t)length < capacity;
}

/**
 * 项目根目录归一化：把安卓的 /data/user/0 别名写成 /data/data（只改确定的别名，其它路径原样），
 * 和 engine/project-tools.mjs / project-deps.mjs / ProjectCaches.kt / zcode-toolchain.cmake 一致。
 */
static inline int zc_project_root_normalize(const char *raw, char *out, size_t capacity) {
    if (!raw || !out || capacity == 0) return 0;
    static const char from[] = "/data/user/0";
    size_t from_length = sizeof from - 1;
    if (strncmp(raw, from, from_length) == 0 && (raw[from_length] == '/' || raw[from_length] == 0)) {
        int written = snprintf(out, capacity, "/data/data%s", raw + from_length);
        return written > 0 && (size_t)written < capacity;
    }
    int written = snprintf(out, capacity, "%s", raw);
    return written > 0 && (size_t)written < capacity;
}

/**
 * 本项目依赖目录里属于这个工具的那一块：<projects_root>/<sha256(归一化工作区路径) 前 16 位>/<subdir>。
 * 哈希的输入是归一化后的项目根字符串（和 shell 函数 zc_project_cache / project-deps.mjs 一样），
 * 不是解析后的路径——两处不一致就会算出两个目录。
 */
static inline int zc_project_deps(const char *projects_root, const char *workspace_raw, const char *subdir, char *out, size_t capacity) {
    if (!projects_root || !projects_root[0] || !workspace_raw || !workspace_raw[0] || !subdir || !subdir[0]
        || strchr(subdir, '/') || strcmp(subdir, ".") == 0 || strcmp(subdir, "..") == 0) return 0;
    char root[PATH_MAX];
    if (!zc_project_root_normalize(workspace_raw, root, sizeof root)) return 0;
    char hash[17];
    zc_sha256_hex16(root, hash);
    int length = snprintf(out, capacity, "%s/%s/%s", projects_root, hash, subdir);
    return length > 0 && (size_t)length < capacity;
}

/** 当前项目桶里的白名单相对目录（readDeps 用）：只能是干净的相对路径，不能逃出 <projects>/<哈希>/。 */
static inline int zc_cli_read_deps_allowed(const char *rel) {
    return rel && (strcmp(rel, "deps/jdk") == 0 || strcmp(rel, "deps/android-sdk") == 0);
}

/** App 目录里只读给特定工具的白名单目录（readAppDirs 用）；目前只有构建工具目录（android.jar 真文件在这里）。 */
static inline int zc_cli_read_app_dir_allowed(const char *rel) {
    return rel && strcmp(rel, "files/build-tools") == 0;
}

static inline int zc_project_relative_deps(const char *projects_root, const char *workspace_raw, const char *rel, char *out, size_t capacity) {
    if (!projects_root || !projects_root[0] || !workspace_raw || !workspace_raw[0] || !rel || !rel[0] || rel[0] == '/') return 0;
    if (!zc_cli_read_deps_allowed(rel)) return 0;
    const char *scan = rel;
    while (*scan) {
        const char *segment = scan;
        while (*scan && *scan != '/') {
            unsigned char byte = (unsigned char)*scan;
            int ok = (byte >= 'A' && byte <= 'Z') || (byte >= 'a' && byte <= 'z') || (byte >= '0' && byte <= '9') || byte == '.' || byte == '_' || byte == '-';
            if (!ok || byte < 0x20 || byte == 0x7f) return 0;
            scan++;
        }
        size_t length = (size_t)(scan - segment);
        if (length == 0 || (length == 1 && segment[0] == '.') || (length == 2 && segment[0] == '.' && segment[1] == '.')) return 0;
        if (*scan == '/') {
            scan++;
            if (!*scan) return 0;
        }
    }
    char root[PATH_MAX];
    if (!zc_project_root_normalize(workspace_raw, root, sizeof root)) return 0;
    char hash[17];
    zc_sha256_hex16(root, hash);
    int length = snprintf(out, capacity, "%s/%s/%s", projects_root, hash, rel);
    return length > 0 && (size_t)length < capacity;
}

/* ── 收窄方案：把「外置工具只能碰哪儿」算出来（纯计算，不碰全局状态，所以电脑上也能测） ── */

#define ZC_CLI_MAX_RO 48

typedef struct {
    char tool[128];                 /* 工具名 */
    char workspace[PATH_MAX];       /* 当前工作区（解析后的真实路径） */
    char deps[PATH_MAX];            /* 本项目依赖目录里属于它的那一块；没有就是空的 */
    char tool_dir[PATH_MAX];        /* 自己的程序目录 files/cli/<工具名> */
    char tmp[PATH_MAX];             /* <家>/<工具名>/tmp：工具起的子进程可写 */
    int nrw;
    char rw[4][PATH_MAX];
    int nro;
    char ro[ZC_CLI_MAX_RO][PATH_MAX];
} zc_cli_plan;

/** [path] 是不是在 [root] 下面（或者就是它）。和 guard.c 的 under 同一个规矩。 */
static inline int zc_under(const char *path, const char *root) {
    size_t length = strlen(root);
    if (length == 0) return 0;
    if (length == 1 && root[0] == '/') return 1;
    return strncmp(path, root, length) == 0 && (path[length] == 0 || (path[length] == '/' && root[length - 1] != '/'));
}

static inline int zc_policy_string(const char *open, const char *close, const char *key, char *out, size_t capacity) {
    const char *value = zc_json_key(open, close, key);
    return value && zc_json_string(value, close, out, capacity);
}

static inline void zc_plan_add(char list[][PATH_MAX], int *count, int capacity, const char *path) {
    if (*count >= capacity || !path || !path[0]) return;
    int length = snprintf(list[*count], PATH_MAX, "%s", path);
    if (length <= 0 || length >= PATH_MAX) return;
    (*count)++;
}

/**
 * 算出外置工具 [tool] 这一支的窄权限（成功返回 1，失败返回 0 并在 [why] 里说原因——调用方失败时要全拒）。
 *   读写：当前工作区（[project_raw] 解析后必须落在 cliPolicy.workspaceRoot 下面正好一层，否则用 defaultWorkspace）、/dev、
 *         本项目依赖目录里属于它的子目录（工作区合法且 cliPolicy 给这个工具声明了 deps 才有）。
 *   只读：自己的程序目录、glibc 运行库、CA 证书目录、redirect 的每个系统路径前缀（见下）、声明了 runtime 时运行时工具的目录
 *         （1.7.4），以及原来只读名单里不在 App 目录下面的那些（/system、/proc、/data/app……）。
 *   别的（下载文件夹、别的项目、App 的配置和凭据、引擎、日志、别的工具的家）都不在名单里，护栏照常拒绝。
 * [resolve] 把路径解析成真实路径（启动器传 realpath，护栏传它自己那个和内核一个语义的解析）。
 */
static inline int zc_cli_narrow_plan(const char *json, const char *tool, const char *project_raw,
                                     const char *cli_root, const char *cli_home,
                                     char *const *base_ro, int base_nro,
                                     int (*resolve)(const char *, char *, size_t),
                                     zc_cli_plan *plan, const char **why) {
    memset(plan, 0, sizeof *plan);
    const char *open = NULL, *close = NULL;
    if (!json || !zc_cli_policy(json, &open, &close)) { *why = "规则文件里没有 cliPolicy（外置工具的权限规则）"; return 0; }
    char app_dir[PATH_MAX], workspace_root[PATH_MAX], default_workspace[PATH_MAX], projects_root[PATH_MAX], glibc_dir[PATH_MAX], certs_dir[PATH_MAX];
    if (!zc_policy_string(open, close, "appDir", app_dir, sizeof app_dir)
        || !zc_policy_string(open, close, "workspaceRoot", workspace_root, sizeof workspace_root)
        || !zc_policy_string(open, close, "defaultWorkspace", default_workspace, sizeof default_workspace)
        || !zc_policy_string(open, close, "projectsRoot", projects_root, sizeof projects_root)
        || !zc_policy_string(open, close, "glibcDir", glibc_dir, sizeof glibc_dir)
        || !zc_policy_string(open, close, "certsDir", certs_dir, sizeof certs_dir)) {
        *why = "cliPolicy 里的几样路径不全";
        return 0;
    }
    if (!tool || !tool[0] || strlen(tool) >= sizeof plan->tool || strchr(tool, '/') || !strcmp(tool, ".") || !strcmp(tool, "..")) {
        *why = "认不出这是哪个外置工具（没有 ZCODE_CLI_TOOL）";
        return 0;
    }
    const char *tool_open = NULL, *tool_close = NULL;
    if (!zc_cli_policy_tool(json, tool, &tool_open, &tool_close)) { *why = "cliPolicy 里没有这个工具的条目"; return 0; }
    if (!cli_root || !cli_root[0]) { *why = "规则里没有工具目录（cliRoot）"; return 0; }
    char deps_subdir[64];
    deps_subdir[0] = 0;
    zc_policy_string(tool_open, tool_close, "deps", deps_subdir, sizeof deps_subdir);
    // 借别的工具当运行时（1.7.4）：规则里这个工具的 runtime 是另一个工具的名字（SQLLine 借外置 JDK 的 bin/java 和它的运行库），
    // 那个工具的整个目录进只读名单（只读：写照旧拒）。名字不合规矩、或者就是它自己，都不运行。没写 runtime 的工具不变。
    char runtime[128] = "";
    const char *runtime_value = zc_json_key(tool_open, tool_close, "runtime");
    if (runtime_value) {
        if (!zc_json_string(runtime_value, tool_close, runtime, sizeof runtime) || strchr(runtime, '/')
            || !runtime[0] || !strcmp(runtime, ".") || !strcmp(runtime, "..") || !strcmp(runtime, tool)) {
            *why = "规则里这个工具的 runtime 不对（只能是别的工具的名字）";
            return 0;
        }
    }
    // 这个工具用哪一套 glibc（多套，见 ldlaunch.c 文件头 1.7.x）：没写就是原来那一套（glibcDir），一个字节不变；
    // 写了编号的，只读名单里把原来那一套换成它自己的 glibc<编号>Dir——各套隔离，各自只读得到自己用的那一套。
    // 编号不认识、或者规则里没有它那一套的目录（glibc<编号>Dir），都不运行（宁可不起，不能用错）。
    const char *glibc_value = zc_json_key(tool_open, tool_close, "glibc");
    if (glibc_value) {
        char tool_glibc[16];
        tool_glibc[0] = 0;
        if (!zc_json_string(glibc_value, tool_close, tool_glibc, sizeof tool_glibc) || !zc_cli_glibc_set_known(tool_glibc)) {
            *why = "规则里这个工具的 glibc 编号不认识";
            return 0;
        }
        char dir_name[32], key[48], set_dir[PATH_MAX];
        if (!zc_cli_glibc_set_dir_name(tool_glibc, dir_name, sizeof dir_name)
            || snprintf(key, sizeof key, "%sDir", dir_name) >= (int)sizeof key
            || !zc_policy_string(open, close, key, set_dir, sizeof set_dir)) {
            *why = "规则里这个工具的 glibc 一项不对（规则里没有它那一套的 glibc<编号>Dir）";
            return 0;
        }
        snprintf(glibc_dir, sizeof glibc_dir, "%s", set_dir);
    }
    // 目录级路径重定向（1.7.x）：规则里这个工具的 redirect 的每个键（系统路径前缀）进只读名单。
    // 护栏按原始路径判：读 /usr/share/zoneinfo/... 放行（实际打开由垫片换到工具目录里的只读数据，
    // 系统里那个路径在手机上空着）；写照旧拒（只读名单不放写）。没写 redirect 的工具一个字节不变。
    char redirect_prefixes[4][PATH_MAX];
    int redirect_count = 0;
    const char *redirect_value = zc_json_key(tool_open, tool_close, "redirect");
    if (redirect_value) {
        int count = zc_json_object_keys(redirect_value, tool_close, redirect_prefixes, 4);
        if (count < 0) { *why = "规则里这个工具的 redirect 不合规矩（最多 4 对）"; return 0; }
        for (int i = 0; i < count; i++) {
            const char *prefix = redirect_prefixes[i];
            size_t length = strlen(prefix);
            int good = length >= 2 && prefix[0] == '/' && prefix[length - 1] != '/';
            for (size_t j = 0; good && j < length; j++) {
                unsigned char byte = (unsigned char)prefix[j];
                if (byte < 0x20 || byte == 0x7f || byte == '|' || byte == ';') good = 0;
            }
            if (!good) { *why = "规则里这个工具的 redirect 前缀不合规矩"; return 0; }
        }
        redirect_count = count;
    }
    // 系统时区（1.7.2）：声明了 systemTimezone 的工具，只读名单里加上引擎目录里共用的时区库（cliPolicy.zoneinfoDir）；
    // 规则里没有这一项就不运行（宁可不起——启动器设了 TZ 而工具读不到库，会悄悄按 UTC 算）。没声明的工具不变。
    char zoneinfo_dir[PATH_MAX];
    int use_timezone = 0;
    const char *timezone_value = zc_json_key(tool_open, tool_close, "systemTimezone");
    if (timezone_value) {
        while (*timezone_value == ' ' || *timezone_value == '\t' || *timezone_value == '\n' || *timezone_value == '\r') timezone_value++;
        if (strncmp(timezone_value, "true", 4) == 0) {
            if (!zc_policy_string(open, close, "zoneinfoDir", zoneinfo_dir, sizeof zoneinfo_dir)) {
                *why = "规则里这个工具要跟设备的时区走，但没有共用的时区库目录（zoneinfoDir）";
                return 0;
            }
            use_timezone = 1;
        }
    }

    int workspace_ok = zc_workspace_real(project_raw, workspace_root, plan->workspace, sizeof plan->workspace, resolve);
    if (!workspace_ok) snprintf(plan->workspace, sizeof plan->workspace, "%s", default_workspace);
    zc_plan_add(plan->rw, &plan->nrw, 4, plan->workspace);
    zc_plan_add(plan->rw, &plan->nrw, 4, "/dev");
    if (workspace_ok && deps_subdir[0] && zc_project_deps(projects_root, project_raw, deps_subdir, plan->deps, sizeof plan->deps)) {
        zc_plan_add(plan->rw, &plan->nrw, 4, plan->deps);
    } else {
        plan->deps[0] = 0;
    }
    // 1.7.5：readDeps 只允许当前项目桶里的 deps/jdk、deps/android-sdk 两个相对目录，且只能是只读。
    char read_deps[2][PATH_MAX];
    int read_deps_count = 0;
    const char *read_deps_value = zc_json_key(tool_open, tool_close, "readDeps");
    if (read_deps_value) {
        read_deps_count = zc_json_string_array(read_deps_value, tool_close, &read_deps[0][0], sizeof read_deps[0], 2);
        if (read_deps_count <= 0) {
            *why = "规则里这个工具的 readDeps 不对（只能是最多两个白名单相对目录）";
            return 0;
        }
        for (int i = 0; i < read_deps_count; i++) {
            if (!zc_cli_read_deps_allowed(read_deps[i])) {
                *why = "规则里这个工具的 readDeps 不在白名单里（只允许 deps/jdk、deps/android-sdk）";
                return 0;
            }
        }
    }
    // 1.7.5：readAppDirs 只允许 files/build-tools，且只给声明它的工具；只读放进 ro，不进 rw。
    char read_app_dirs[1][PATH_MAX];
    int read_app_dirs_count = 0;
    const char *read_app_dirs_value = zc_json_key(tool_open, tool_close, "readAppDirs");
    if (read_app_dirs_value) {
        read_app_dirs_count = zc_json_string_array(read_app_dirs_value, tool_close, &read_app_dirs[0][0], sizeof read_app_dirs[0], 1);
        if (read_app_dirs_count <= 0) {
            *why = "规则里这个工具的 readAppDirs 不对（只允许 files/build-tools）";
            return 0;
        }
        for (int i = 0; i < read_app_dirs_count; i++) {
            if (!zc_cli_read_app_dir_allowed(read_app_dirs[i])) {
                *why = "规则里这个工具的 readAppDirs 不在白名单里（只允许 files/build-tools）";
                return 0;
            }
        }
    }
    if (snprintf(plan->tool_dir, sizeof plan->tool_dir, "%s/%s", cli_root, tool) >= (int)sizeof plan->tool_dir) {
        *why = "工具目录的路径太长";
        return 0;
    }
    zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, plan->tool_dir);
    // 运行时工具的目录（只读；只有声明了 runtime 的工具有这一项）。
    if (runtime[0]) {
        char runtime_dir[PATH_MAX];
        if (snprintf(runtime_dir, sizeof runtime_dir, "%s/%s", cli_root, runtime) >= (int)sizeof runtime_dir) {
            *why = "运行时工具的目录路径太长";
            return 0;
        }
        zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, runtime_dir);
    }
    zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, glibc_dir);
    zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, certs_dir);
    for (int i = 0; i < base_nro; i++) {
        if (base_ro[i] && !zc_under(base_ro[i], app_dir)) zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, base_ro[i]);
    }
    // 重定向前缀排在现有的只读项后面（只读名单只放读；写仍按可写名单拒）。
    for (int i = 0; i < redirect_count; i++) zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, redirect_prefixes[i]);
    // 共用的时区库（只读；只有声明了 systemTimezone 的工具有这一项）。
    if (use_timezone) zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, zoneinfo_dir);
    // 当前项目的只读依赖（readDeps）：工作区不合法时不放行，绝不指到别的项目。
    if (read_app_dirs_count > 0) {
        char read_app_path[PATH_MAX];
        for (int i = 0; i < read_app_dirs_count; i++) {
            if (!app_dir[0] || app_dir[0] != '/'
                || snprintf(read_app_path, sizeof read_app_path, "%s/%s", app_dir, read_app_dirs[i]) >= (int)sizeof read_app_path) {
                *why = "规则里这个工具的 readAppDirs 路径不合规矩";
                return 0;
            }
            zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, read_app_path);
        }
    }
    if (workspace_ok && read_deps_count > 0) {
        for (int i = 0; i < read_deps_count; i++) {
            char read_path[PATH_MAX];
            if (!zc_project_relative_deps(projects_root, project_raw, read_deps[i], read_path, sizeof read_path)) {
                *why = "规则里这个工具的 readDeps 路径不合规矩";
                return 0;
            }
            if (plan->deps[0] && zc_under(read_path, plan->deps)) {
                *why = "规则里这个工具的 readDeps 落在可写依赖目录下面（必须只读）";
                return 0;
            }
            zc_plan_add(plan->ro, &plan->nro, ZC_CLI_MAX_RO, read_path);
        }
    }
    if (cli_home && cli_home[0]) snprintf(plan->tmp, sizeof plan->tmp, "%s/%s/tmp", cli_home, tool);
    snprintf(plan->tool, sizeof plan->tool, "%s", tool);
    return 1;
}

/**
 * 窄权限下「目标是个目录就放行」只对允许范围的长辈目录成立（工具逐级往上找配置、解析路径里的链接、建目录时都要碰它们）。
 * 把 rw / ro 每一项的各级祖先（不含自己、不含根）去重后放进 [out]。
 */
static inline void zc_cli_plan_ancestors(const zc_cli_plan *plan, char out[][PATH_MAX], int capacity, int *count) {
    *count = 0;
    for (int i = 0; i < plan->nrw + plan->nro; i++) {
        const char *root = i < plan->nrw ? plan->rw[i] : plan->ro[i - plan->nrw];
        char copy[PATH_MAX];
        if (snprintf(copy, sizeof copy, "%s", root) >= (int)sizeof copy) continue;
        for (;;) {
            char *slash = strrchr(copy, '/');
            if (!slash || slash == copy) break;
            *slash = 0;
            int known = 0;
            for (int k = 0; k < *count; k++) if (strcmp(out[k], copy) == 0) { known = 1; break; }
            if (!known && *count < capacity) {
                snprintf(out[*count], PATH_MAX, "%s", copy);
                (*count)++;
            }
        }
    }
}

#endif
